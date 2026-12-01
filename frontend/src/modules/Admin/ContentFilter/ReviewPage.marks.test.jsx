import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

// I / O away from the part in hand mark a new part; near it they move its edges (review UX redesign, Task 10).
// The scaffold of ReviewPage.station.test.jsx.
const calls = [];
const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), sampled: vi.fn(), child: () => log };
let rerender = () => {};
const reload = vi.fn(async () => { payload = { ...payload }; rerender(); });
let payload;
vi.mock('../../../lib/logging/Logger.js', () => ({ default: () => log, flushLogs: async () => true }));
const React = await import('react');
vi.mock('../../../lib/hooks/useApiResource.js', () => ({
  useApiResource: () => {
    const [, setN] = React.useState(0);
    rerender = () => setN((n) => n + 1);
    return { data: payload, loading: false, error: null, reload, refresh: reload };
  },
  invalidateApiResources: vi.fn(),
}));
vi.mock('./useReviewClips.js', () => ({ useReviewClips: () => {} }));
vi.mock('../../../lib/api.mjs', () => ({ DaylightAPI: async (path, body, method) => { calls.push({ path, body, method }); return {}; } }));
vi.mock('../../../../../__app_modules/media/media/browser/playback.mjs', () => ({ default: () => <div /> }));
const { previewStore } = await import('../../../../../__app_modules/media/media/browser/content-filter/adminWorkspace.mjs');
const { ContentFilterReview } = await import('./ContentFilterAdmin.jsx');
const { resetWriteQueues } = await import('./effectHolds.js');
const { markStore } = await import('./markStore.js');

const row = (id, label, over = {}) => ({ id, peekId: id.split(':')[1], members: [id.split(':')[1]], kind: 'words', group: 'profanity', label, modality: 'said', in: 10, out: 10.5, effect: 'bleep', card: null, handFixed: false, unsure: [], reviewed: null, verdict: null, ...over });
const base = (rows) => ({ title: 'F', certification: { level: 'machine' }, audit: { ok: true, fresh: true }, wordRulings: {}, rows,
  reviewed: 0, total: rows.length, job: null, signOff: { ready: false, missing: [], parent: null } });
const show = () => render(<MantineProvider><MemoryRouter initialEntries={['/admin/content/filter/77']}><Routes><Route path="/admin/content/filter/:ratingKey/:rowId?" element={<ContentFilterReview />} /></Routes></MemoryRouter></MantineProvider>);
const press = (key, init = {}, target = document.body) => fireEvent.keyDown(target, { key, ...init });
let now = 0;
const at = (t) => { now = t; };
const newCard = () => screen.queryByLabelText('New part');
const logged = (level, event) => log[level].mock.calls.filter((c) => c[0] === event);
const writes = () => calls.filter((c) => c.method !== 'GET');
const added = () => previewStore.getSnapshot().drafts?.$add?.[0] ?? null;

beforeEach(() => {
  cleanup(); resetWriteQueues(); calls.length = 0; vi.clearAllMocks(); previewStore.reset(); markStore.set(null);
  payload = base([row('cue:w1', 'alpha', { in: 10, out: 10.5 })]);
  now = 0;
  vi.spyOn(previewStore, 'currentTime').mockImplementation(() => now);
  vi.spyOn(previewStore, 'playSpan').mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('I / O marks a new part away from the part in hand', () => {
  it('I then O far away opens exactly one new part with those times and leaves the part in hand alone', () => {
    show();
    at(60); press('i');
    at(62.4); press('o');
    expect(screen.getAllByLabelText('New part')).toHaveLength(1);
    expect(added()).toMatchObject({ in: 60, out: 62.4 });
    expect(within(newCard()).getByText('1:00.00–1:02.40, 2.4 s')).toBeTruthy();
    expect(writes().filter((c) => c.method === 'PUT')).toHaveLength(0);
    expect(document.querySelector('[data-row-id="cue:w1"]').getAttribute('title')).toBe('0:10.0–0:10.5');
    expect(logged('info', 'content_filter.review.mark.pending')).toHaveLength(1);
    expect(logged('info', 'content_filter.review.mark.created')).toHaveLength(1);
    expect(logged('info', 'content_filter.review.mark.created')[0][1]).toEqual({ rk: '77', in: 60, out: 62.4, swapped: false, overlaps: [] });
    expect(previewStore.playSpan).toHaveBeenCalled();
    expect(markStore.get()).toBeNull();
  });

  it('I and O near the part in hand adjust it, as today', async () => {
    show();
    at(11); press('o');
    expect(newCard()).toBeNull();
    expect(markStore.get()).toBeNull();
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT' && c.path.endsWith('/cues/w1'))).toBeTruthy(), { timeout: 2000 });
    expect(calls.find((c) => c.method === 'PUT' && c.path.endsWith('/cues/w1')).body).toEqual({ nudge: { in: 10, out: 11 } });
  });

  it('arriving at a part (the film 4 s before it), I adjusts that part, not a new one', async () => {
    show();
    at(6); press('i');
    expect(markStore.get()).toBeNull();
    expect(logged('info', 'content_filter.review.mark.pending')).toHaveLength(0);
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT' && c.path.endsWith('/cues/w1'))).toBeTruthy(), { timeout: 2000 });
    expect(calls.find((c) => c.method === 'PUT' && c.path.endsWith('/cues/w1')).body).toEqual({ nudge: { in: 6, out: 10.5 } });
  });

  it('with no playhead yet the caption says nothing about I / O', () => {
    now = null;
    show();
    expect(document.querySelector('.cf-strip-caption')).toBeTruthy();
    expect(document.querySelector('.cf-markmode')).toBeNull();
  });

  it('a new part across a part on another channel is not an overlap (a word inside a blur is normal)', () => {
    payload = base([row('cue:w1', 'alpha', { in: 10, out: 10.5 }), row('subject:p1', 'poster', { kind: 'picture', modality: 'shown', effect: 'blur', in: 63, out: 70, members: ['p1'] })]);
    show();
    at(60); press('i');
    at(64.5); press('o');
    const card = newCard();
    expect(within(card).queryByText(/^Overlaps/)).toBeNull();
    expect(card.querySelector('.cf-strip__band:not(.is-neighbour)').classList.contains('is-overlap')).toBe(false);
    expect(logged('info', 'content_filter.review.mark.created')[0][1]).toMatchObject({ overlaps: [] });
  });

  it('Esc cancels a pending mark', () => {
    show();
    at(60); press('i');
    expect(markStore.get()).toBe(60);
    press('Escape');
    expect(markStore.get()).toBeNull();
    expect(logged('info', 'content_filter.review.mark.cancelled')[0][1]).toEqual({ rk: '77', at: 60, via: 'key' });
    expect(newCard()).toBeNull();
  });

  it('O without a pending mark far away does nothing but hint', () => {
    show();
    at(60); press('o');
    expect(newCard()).toBeNull();
    expect(writes()).toHaveLength(0);
    expect(screen.getByText('Press I first to start a new part.')).toBeTruthy();
  });

  it('I again moves the pending mark', () => {
    show();
    at(60); press('i');
    at(61); press('i');
    expect(markStore.get()).toBe(61);
    const pending = logged('info', 'content_filter.review.mark.pending');
    expect(pending.map((c) => c[1])).toEqual([{ rk: '77', at: 60, moved: false }, { rk: '77', at: 61, moved: true }]);
  });

  it('O before I swaps', () => {
    show();
    at(60); press('i');
    at(58); press('o');
    expect(added()).toMatchObject({ in: 58, out: 60 });
    expect(screen.getByText('In and out were swapped.')).toBeTruthy();
    expect(logged('info', 'content_filter.review.mark.created')[0][1]).toMatchObject({ in: 58, out: 60, swapped: true });
  });

  it('O at the mark is refused', () => {
    show();
    at(60); press('i');
    press('o');
    expect(newCard()).toBeNull();
    expect(screen.getByText('The out point is where the in point is: play on, then press O.')).toBeTruthy();
    expect(logged('info', 'content_filter.review.mark_refused')).toHaveLength(1);
    expect(markStore.get()).toBe(60);
  });

  it('O within 0.05 s of the mark is refused like O at the mark', () => {
    show();
    at(60); press('i');
    at(60.03); press('o');
    expect(newCard()).toBeNull();
    expect(screen.getByText('The out point is where the in point is: play on, then press O.')).toBeTruthy();
    expect(markStore.get()).toBe(60);
    at(59.96); press('o');
    expect(newCard()).toBeNull();
    at(60.05); press('o');
    expect(added()).toMatchObject({ in: 60, out: 60.05 });
  });

  it('near several parts together, the label says so', () => {
    vi.useFakeTimers();
    payload = base([row('subject:g1', 'group', { members: ['a', 'b'], in: 10, out: 12 })]);
    at(11);
    show();
    act(() => { vi.advanceTimersByTime(100); });
    expect(document.querySelector('.cf-markmode').textContent).toBe('I/O off: several parts together');
  });

  it('just past the near window after a part, I starts a new part (the card would refuse it)', () => {
    show();
    at(13); press('i');
    expect(markStore.get()).toBe(13);
    expect(writes()).toHaveLength(0);
  });

  it('the label follows the playhead', () => {
    vi.useFakeTimers();
    at(11);
    show();
    act(() => { vi.advanceTimersByTime(100); });
    const label = () => document.querySelector('.cf-markmode');
    expect(label().textContent).toBe('I/O → Part 1 edges');
    expect(label().getAttribute('data-mode')).toBe('edges');
    at(60);
    act(() => { vi.advanceTimersByTime(100); });
    expect(label().textContent).toBe('I/O → new part');
    expect(label().getAttribute('data-mode')).toBe('new');
    press('i');
    act(() => { vi.advanceTimersByTime(100); });
    expect(label().textContent).toBe('marking new part from 1:00.0 — O to finish, Esc to cancel');
    expect(label().getAttribute('data-mode')).toBe('pending');
    // Not a live region: the key bar is the page's voice.
    expect(label().closest('[role="status"], [aria-live]')).toBeNull();
    expect(logged('debug', 'content_filter.review.mark.mode-changed').map((c) => c[1].to)).toEqual(expect.arrayContaining(['new', 'pending']));
  });

  it('F, L and E wait while a mark is pending', () => {
    show();
    at(60); press('i');
    press('f'); press('l'); press('e'); press('PageDown');
    expect(writes()).toHaveLength(0);
    expect(screen.getByText('Finish the new part (O) or cancel it (Esc) first.')).toBeTruthy();
    expect(document.querySelector('.cf-fix.is-open, .cf-fix[data-open="true"]')).toBeNull();
    expect(markStore.get()).toBe(60);
  });

  it('Redo (More menu) and the part menu effect item wait while a mark is pending, and Keep it filtered is not the primary', async () => {
    show();
    at(60); press('i');
    expect(screen.getByRole('button', { name: /^Keep it filtered/ })).not.toHaveClass('is-primary');
    fireEvent.click(screen.getByRole('button', { name: /^More for this part/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Redo/ }));
    expect(screen.queryByRole('toolbar', { name: 'Redo reason' })).toBeNull();
    expect(screen.getByText('Finish the new part (O) or cancel it (Esc) first.')).toBeTruthy();
    fireEvent.contextMenu(document.querySelector('[data-row-id="cue:w1"] .cf-review__pick'), { clientX: 400, clientY: 300 });
    await screen.findByRole('menu');
    fireEvent.click(screen.getByRole('menuitem', { name: /^Mute/ }));
    await new Promise((r) => setTimeout(r, 50));
    expect(writes()).toHaveLength(0);
    expect(markStore.get()).toBe(60);
  });

  it('/ with a mark pending cancels it and opens a part at the playhead', () => {
    show();
    at(60); press('i');
    at(62); press('/');
    expect(markStore.get()).toBeNull();
    expect(logged('info', 'content_filter.review.mark.cancelled')[0][1]).toEqual({ rk: '77', at: 60, via: 'slash' });
    expect(added()).toMatchObject({ in: 61.9 });
  });

  it('an overlapping new part is flagged and its first edge drag does not jump', () => {
    payload = base([row('cue:w1', 'alpha', { in: 10, out: 10.5 }), row('cue:w2', 'bravo', { in: 64, out: 65 })]);
    show();
    expect(document.querySelector('.is-selected')?.getAttribute('data-row-id')).toBe('cue:w1');
    at(60); press('i');
    at(64.5); press('o');
    const card = newCard();
    expect(within(card).getByText('Overlaps "bravo"')).toBeTruthy();
    expect(card.querySelector('.cf-strip__band:not(.is-neighbour)').classList.contains('is-overlap')).toBe(true);
    expect(logged('info', 'content_filter.review.mark.created')[0][1]).toMatchObject({ overlaps: ['cue:w2'] });
    const end = within(card).getByRole('slider', { name: 'End' });
    end.focus();
    fireEvent.keyDown(end, { key: 'ArrowRight' });
    expect(added()).toMatchObject({ in: 60, out: 64.55 });
  });

  it('leaving the film clears a pending mark', () => {
    const view = show();
    at(60); press('i');
    view.unmount();
    expect(markStore.get()).toBeNull();
    expect(logged('info', 'content_filter.review.mark.cancelled')[0][1]).toEqual({ rk: '77', at: 60, via: 'leave' });
  });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

// A film started from its subtitles (ops:docs/superpowers/specs/2026-12-01-content-filter-subtitle-to-cue-pipeline-design.md):
// the page while they are read, when the read failed, and once it landed with nothing or with gaps.
let payload;
const calls = [];
const reload = vi.fn();
vi.mock('../../../lib/hooks/useApiResource.js', () => ({ useApiResource: () => ({ data: payload, loading: false, error: null, reload, refresh: async () => {}, poll: async () => {} }) }));
vi.mock('../../../lib/api.mjs', () => ({ DaylightAPI: async (path, body, method) => { calls.push({ path, body, method }); return {}; } }));
vi.mock('../../../../../__app_modules/media/media/browser/playback.mjs', () => ({ default: () => <div data-testid="player" /> }));
const { ContentFilterReview } = await import('./ContentFilterAdmin.jsx');

const started = new Date(Date.now() - 3 * 60000).toISOString();
const reading = { title: 'Film A', year: 1999, pending: 'subtitles', rows: [],
  job: { id: 'r1', kind: 'subtitles', status: 'running', step: 'subtitles', steps: [{ name: 'subtitles', status: 'running', startedAt: started, progress: { phase: 'read', done: 4, total: 12 } }] } };
const failed = { ...reading, job: { ...reading.job, status: 'failed', error: 'Jev did not answer for 3 stretches in a row.', steps: [{ name: 'subtitles', status: 'failed', startedAt: started }] } };
const household = { title: 'Film A', household: true, certification: { level: 'none' }, audit: { ok: true, fresh: true, failures: [] }, rows: [], reviewed: 0, total: 0, job: null,
  signOff: { ready: false, missing: ['No parts yet: press / at a moment to add one'], parent: null },
  status: { filters: { present: true, parts: 0 }, refined: { present: false, measured: 0, of: 0 }, certified: 'none', household: true, next: 'add-parts' },
  subtitles: { language: 'eng', lines: 1200, stretches: { total: 12, read: 12, failed: 0 }, unread: [] } };
const show = () => render(<MantineProvider><MemoryRouter initialEntries={['/admin/content/filter/700804']}><Routes>
  <Route path="/admin/content/filter" element={<div>library</div>} />
  <Route path="/admin/content/filter/:ratingKey" element={<ContentFilterReview />} /></Routes></MemoryRouter></MantineProvider>);

describe('review page: a film started from its subtitles', () => {
  beforeEach(() => { cleanup(); calls.length = 0; reload.mockClear(); });

  it('a pending subtitles film shows the run lock and no list', () => {
    payload = reading;
    const { container } = show();
    expect(screen.getByRole('status').textContent).toMatch(/Reading this film’s subtitles/);
    expect(screen.getByText(/Reading the subtitles — 4 of 12/)).toBeTruthy();
    expect(screen.getByText('Film A (1999)')).toBeTruthy();
    expect(container.querySelector('.cf-review__list')).toBeNull();
    expect(screen.queryByLabelText('Part under review')).toBeNull();
  });

  it('a failed one offers Start empty instead and Try again', async () => {
    payload = failed;
    show();
    expect(screen.getByText('Jev did not answer for 3 stretches in a row.')).toBeTruthy();
    expect(screen.queryByText(/Reading this film’s subtitles/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(calls.at(-1)).toEqual({ path: 'api/v1/content-filter/700804/start', body: { from: 'subtitles' }, method: 'POST' }));
    await waitFor(() => expect(reload).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: 'Start empty instead' }));
    await waitFor(() => expect(calls.at(-1)).toEqual({ path: 'api/v1/content-filter/700804/start', body: {}, method: 'POST' }));
  });

  it('an interrupted read says so, never that it is reading', () => {
    payload = { ...failed, job: { ...failed.job, status: 'interrupted', error: null } };
    show();
    expect(screen.getByText('The read stopped before it finished.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('when the read lands, the next read of the film is its review', () => {
    payload = reading;
    const view = show();
    expect(screen.getByText(/Reading this film’s subtitles/)).toBeTruthy();
    // The poll's next GET answers with the film's review once its list is saved.
    payload = household;
    view.rerender(<MantineProvider><MemoryRouter initialEntries={['/admin/content/filter/700804']}><Routes>
      <Route path="/admin/content/filter/:ratingKey" element={<ContentFilterReview />} /></Routes></MemoryRouter></MantineProvider>);
    expect(view.container.querySelector('.cf-review-page')).toBeTruthy();
    expect(screen.getAllByText('Its subtitles had nothing to flag. Press / at a moment to add a part.').length).toBeGreaterThan(0);
    expect(screen.queryByText(/Reading this film’s subtitles/)).toBeNull();
  });

  it('an empty subtitles film says nothing was flagged', () => {
    payload = household;
    show();
    expect(screen.getAllByText('Its subtitles had nothing to flag. Press / at a moment to add a part.').length).toBeGreaterThan(0);
    expect(screen.queryByText('No parts yet. Press / at a moment to add one.')).toBeNull();
  });

  it('unread minutes are named', () => {
    payload = { ...household, subtitles: { ...household.subtitles, unread: [{ in: 600, out: 900, reason: 'timeout' }, { in: 3600, out: 3720 }] } };
    show();
    expect(screen.getByText('Its subtitles were not read between 10:00–15:00, 1:00:00–1:02:00')).toBeTruthy();
  });

  it('listed words not read: named beside the unread line, and the empty line says situations only', () => {
    payload = { ...household, subtitles: { ...household.subtitles, language: 'fra', words: { read: false, why: 'fra subtitles' } } };
    show();
    expect(screen.getByText('Listed words not checked: fra subtitles')).toBeTruthy();
    expect(screen.getAllByText('Its subtitles were read for situations only (fra subtitles). Press / at a moment to add a part.').length).toBeGreaterThan(0);
    expect(screen.queryByText(/nothing to flag/)).toBeNull();
  });

  it('a failed read shows its error without the Read n/N progress lines', () => {
    payload = { ...failed, job: { ...failed.job, error: 'Read 3/12 stretches\nRead 4/12 stretches\nJev did not answer for 8 of 12 stretches; nothing was saved.' } };
    show();
    expect(screen.getByText('Jev did not answer for 8 of 12 stretches; nothing was saved.')).toBeTruthy();
    expect(screen.queryByText(/Read 3\/12/)).toBeNull();
  });

  it('a film started empty keeps its own words', () => {
    payload = { ...household, subtitles: undefined };
    show();
    expect(screen.getAllByText('No parts yet. Press / at a moment to add one.').length).toBeGreaterThan(0);
    expect(screen.queryByText(/Its subtitles/)).toBeNull();
  });
});

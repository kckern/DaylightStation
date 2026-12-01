import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

// Start a filter for a Plex film with no cue list (ops:docs/superpowers/specs/2026-11-30-content-filter-hand-added-parts-design.md).
const calls = [];
let refuse = null;
vi.mock('../../../lib/api.mjs', () => ({
  DaylightAPI: async (path, body, method) => {
    calls.push({ path, body, method });
    if (path.includes('/library/plex-movies')) return { movies: [{ ratingKey: '5', title: 'Heidi', year: 1937, hasFilter: false }, { ratingKey: '7', title: 'Heidi', year: 2015, hasFilter: true },
      { ratingKey: '9', title: 'Heidi', year: 1952, hasFilter: false, reading: true, readStatus: 'running' },
      { ratingKey: '11', title: 'Heidi', year: 1968, hasFilter: false, reading: true, readStatus: 'failed' }] };
    if (path.endsWith('/start') && refuse) { const e = new Error('HTTP 409: Conflict'); e.status = 409; e.body = { error: refuse }; throw e; }
    if (path.endsWith('/start') && body?.from === 'subtitles') return { ratingKey: '5', title: 'Heidi', year: 1937, run: { id: 'r1', kind: 'subtitles', subtitle: { streamIds: [3, 4] } } };
    if (path.endsWith('/start')) return { ratingKey: '5', title: 'Heidi', year: 1937 };
    return {};
  },
}));
const { StartFilter } = await import('./StartFilter.jsx');
const { cardStep } = await import('./railStages.js');
const show = () => render(<MantineProvider env="test"><MemoryRouter initialEntries={['/admin/content/filter']}><Routes>
  <Route path="/admin/content/filter" element={<StartFilter />} />
  <Route path="/admin/content/filter/:ratingKey" element={<div>film page</div>} /></Routes></MemoryRouter></MantineProvider>);

describe('Start a filter', () => {
  beforeEach(() => { cleanup(); calls.length = 0; refuse = null; });
  const search = async () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Start a filter' }));
    fireEvent.change(screen.getByLabelText('Find a Plex film'), { target: { value: 'hei' } });
    return within(await screen.findByRole('group', { name: 'Heidi (1937)' }));
  };
  it('searches Plex films, starts the one picked and opens its page', async () => {
    const film = await search();
    const pick = film.getByRole('button', { name: 'Start empty' });
    expect(calls[0]).toMatchObject({ path: 'api/v1/content-filter/library/plex-movies?q=hei' });
    // A film that already has a filter is opened, not started again.
    expect(screen.getByRole('link', { name: /Heidi \(2015\)/ })).toBeTruthy();
    fireEvent.click(pick);
    await waitFor(() => expect(screen.getByText('film page')).toBeTruthy());
    expect(calls.at(-1)).toEqual({ path: 'api/v1/content-filter/5/start', body: {}, method: 'POST' });
  });
  it('offers Start empty and Read its subtitles for a film with no filter', async () => {
    const film = await search();
    expect(film.getByRole('button', { name: 'Start empty' })).toBeTruthy();
    expect(film.getByRole('button', { name: 'Read its subtitles' })).toBeTruthy();
    // A film whose subtitles are being read links to its page instead.
    const reading = within(screen.getByRole('group', { name: 'Heidi (1952)' }));
    expect(reading.getByRole('link', { name: 'Reading its subtitles' }).getAttribute('href')).toBe('/admin/content/filter/9');
    expect(reading.queryByRole('button')).toBeNull();
    // A read that failed is not "being read": its page has the error and what to do.
    const failedRead = within(screen.getByRole('group', { name: 'Heidi (1968)' }));
    expect(failedRead.getByRole('link', { name: 'Subtitles not read' }).getAttribute('href')).toBe('/admin/content/filter/11');
    expect(failedRead.queryByText('Reading its subtitles')).toBeNull();
  });
  it('Read its subtitles posts from:subtitles and navigates', async () => {
    const film = await search();
    fireEvent.click(film.getByRole('button', { name: 'Read its subtitles' }));
    await waitFor(() => expect(screen.getByText('film page')).toBeTruthy());
    expect(calls.at(-1)).toEqual({ path: 'api/v1/content-filter/5/start', body: { from: 'subtitles' }, method: 'POST' });
  });
  it('a refusal shows the message in the row', async () => {
    refuse = 'This film has only picture subtitles, which cannot be read as text.';
    const film = await search();
    fireEvent.click(film.getByRole('button', { name: 'Read its subtitles' }));
    await waitFor(() => expect(film.getByRole('status').textContent).toBe(refuse));
    expect(screen.queryByText('film page')).toBeNull();
    // The other rows say nothing.
    expect(within(screen.getByRole('group', { name: 'Heidi (1952)' })).queryByRole('status')).toBeNull();
  });
  it('a started film with no parts says so on its card', () => {
    expect(cardStep({ stage: 'audited', household: true, parts: 0, reviewed: { n: 0, m: 0 } })).toEqual({ text: 'No parts yet', tone: 'todo' });
    expect(cardStep({ stage: 'machine', household: true, parts: 2, reviewed: { n: 2, m: 2 } }).text).toBe('Ready');
  });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

// Start a filter for a Plex film with no cue list (ops:docs/superpowers/specs/2026-11-30-content-filter-hand-added-parts-design.md).
const calls = [];
vi.mock('../../../lib/api.mjs', () => ({
  DaylightAPI: async (path, body, method) => {
    calls.push({ path, body, method });
    if (path.includes('/library/plex-movies')) return { movies: [{ ratingKey: '5', title: 'Heidi', year: 1937, hasFilter: false }, { ratingKey: '7', title: 'Heidi', year: 2015, hasFilter: true }] };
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
  beforeEach(() => { cleanup(); calls.length = 0; });
  it('searches Plex films, starts the one picked and opens its page', async () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Start a filter' }));
    fireEvent.change(screen.getByLabelText('Find a Plex film'), { target: { value: 'hei' } });
    const pick = await screen.findByRole('button', { name: 'Heidi (1937)' });
    expect(calls[0]).toMatchObject({ path: 'api/v1/content-filter/library/plex-movies?q=hei' });
    // A film that already has a filter is opened, not started again.
    expect(screen.getByRole('link', { name: /Heidi \(2015\)/ })).toBeTruthy();
    fireEvent.click(pick);
    await waitFor(() => expect(screen.getByText('film page')).toBeTruthy());
    expect(calls.at(-1)).toEqual({ path: 'api/v1/content-filter/5/start', body: {}, method: 'POST' });
  });
  it('a started film with no parts says so on its card', () => {
    expect(cardStep({ stage: 'audited', household: true, parts: 0, reviewed: { n: 0, m: 0 } })).toEqual({ text: 'No parts yet', tone: 'todo' });
    expect(cardStep({ stage: 'machine', household: true, parts: 2, reviewed: { n: 2, m: 2 } }).text).toBe('Ready');
  });
});

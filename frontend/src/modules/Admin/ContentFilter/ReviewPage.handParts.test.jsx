import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act, cleanup, within } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

// Hand-added parts on the review page (ops:docs/superpowers/specs/2026-11-30-content-filter-hand-added-parts-design.md).
let payload;
const calls = [];
let reply = {};
vi.mock('../../../lib/hooks/useApiResource.js', () => ({ useApiResource: () => ({ data: payload, loading: false, error: null, reload: () => {}, refresh: async () => {}, poll: async () => {} }) }));
vi.mock('../../../lib/api.mjs', () => ({ DaylightAPI: async (path, body, method) => { calls.push({ path, body, method }); return reply; } }));
vi.mock('../../../../../__app_modules/media/media/browser/playback.mjs', () => ({ default: () => <div data-testid="player" /> }));
const { ContentFilterReview } = await import('./ContentFilterAdmin.jsx');
const { previewStore } = await import('../../../../../__app_modules/media/media/browser/content-filter/adminWorkspace.mjs');

const empty = { title: 'Home Film', household: true, certification: { level: 'none' }, audit: { ok: true, fresh: true, failures: [] }, rows: [], reviewed: 0, total: 0, job: null,
  signOff: { ready: false, missing: ['No parts yet: press / at a moment to add one'], parent: null },
  status: { filters: { present: true, parts: 0 }, refined: { present: false, measured: 0, of: 0 }, certified: 'none', household: true, next: 'add-parts' } };
const show = () => render(<MantineProvider><MemoryRouter initialEntries={['/admin/content/filter/700804']}><Routes>
  <Route path="/admin/content/filter/:ratingKey" element={<ContentFilterReview />} />
  <Route path="/admin/content/filter/:ratingKey/:rowId" element={<ContentFilterReview />} /></Routes></MemoryRouter></MantineProvider>);
const press = (key, target = document.body) => fireEvent.keyDown(target, { key });

describe('review page: adding a part by hand', () => {
  beforeEach(() => { cleanup(); calls.length = 0; reply = {}; payload = empty; previewStore.reset(); previewStore.bind({ position: () => 100 }); });

  it('a film with no parts says how to add one, and offers + Part', () => {
    show();
    expect(screen.getAllByText('No parts yet. Press / at a moment to add one.').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: /^Part/ })).toBeTruthy();
  });

  it('/ opens a draft at the playhead; Esc (even from the label) cancels it, nothing saved', () => {
    show();
    const before = calls.length;
    press('/');
    expect(screen.getByLabelText('New part')).toBeTruthy();
    expect(previewStore.getSnapshot().drafts.$add[0]).toMatchObject({ in: 99.9, out: 100.5 });
    const label = within(screen.getByLabelText('New part')).getByLabelText('Label');
    label.focus();
    press('Escape', label);
    expect(screen.queryByLabelText('New part')).toBeNull();
    expect(previewStore.getSnapshot().drafts).toBeNull();
    expect(calls.slice(before)).toHaveLength(0);
  });

  it('S saves; the saved row is listed and in hand before the re-audit lands', async () => {
    reply = { part: { id: 'hand-a', source: 'household', kind: 'speech', category: 'language/profanity', label: 'damn', in: 99.9, out: 100.5, precision: 'ms', effect: 'mute' } };
    show();
    press('/');
    fireEvent.click(screen.getByRole('button', { name: /^Part/ })); // a second open while one is out does nothing
    const card = within(screen.getByLabelText('New part'));
    fireEvent.change(card.getByLabelText('Label'), { target: { value: 'damn' } });
    // Category: pick from the grouped list.
    fireEvent.click(card.getByRole('textbox', { name: 'Category' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Profanity' }));
    document.activeElement?.blur?.();
    await act(async () => { press('s'); });
    await waitFor(() => expect(screen.queryByLabelText('New part')).toBeNull());
    expect(calls.find((c) => c.path.endsWith('/parts'))).toMatchObject({ path: 'api/v1/content-filter/700804/parts', body: { kind: 'speech', category: 'language/profanity', label: 'damn', in: 99.9, out: 100.5, effect: 'mute' } });
    expect(screen.getByLabelText('Part under review')).toBeTruthy();
    expect(screen.getAllByText('damn').length).toBeGreaterThan(0);
  });

  it('a part removed before the re-audit listed it stays gone', async () => {
    reply = { part: { id: 'hand-a', source: 'household', kind: 'speech', category: 'language/profanity', label: 'damn', in: 99.9, out: 100.5, precision: 'ms', effect: 'mute' } };
    const view = show();
    press('/');
    const card = within(screen.getByLabelText('New part'));
    fireEvent.change(card.getByLabelText('Label'), { target: { value: 'damn' } });
    fireEvent.click(card.getByRole('textbox', { name: 'Category' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Profanity' }));
    fireEvent.click(card.getByRole('button', { name: /^Save/ }));
    await screen.findByLabelText('Part under review');
    reply = { removed: 'hand-a' };
    fireEvent.click(within(screen.getByLabelText('Part under review')).getByRole('button', { name: /^Effect:/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove part' }));
    await waitFor(() => expect(screen.queryByLabelText('Part under review')).toBeNull());
    // A re-read that lands before the re-audit (an older list, still without the part).
    payload = { ...empty };
    view.rerender(<MantineProvider><MemoryRouter initialEntries={['/admin/content/filter/700804']}><Routes>
      <Route path="/admin/content/filter/:ratingKey" element={<ContentFilterReview />} />
      <Route path="/admin/content/filter/:ratingKey/:rowId" element={<ContentFilterReview />} /></Routes></MemoryRouter></MantineProvider>);
    await act(async () => {});
    expect(screen.queryByLabelText('Part under review')).toBeNull();
    expect(screen.queryAllByText('damn')).toHaveLength(0);
  });

  it('while a draft is open, the verdict and step keys do nothing', () => {
    show();
    const before = calls.length;
    press('/');
    press('a'); press('PageDown'); press('x');
    expect(calls.slice(before)).toHaveLength(0);
    expect(screen.getByText('Save the new part (S) or cancel it (Esc) first.')).toBeTruthy();
  });
});

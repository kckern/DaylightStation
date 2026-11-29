import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';

const api = vi.hoisted(() => ({ settings: { get: vi.fn(), draft: vi.fn(), discard: vi.fn(), save: vi.fn(), history: vi.fn(), rollback: vi.fn() } }));
vi.mock('../economyAdminApi.js', () => ({ economyAdminApi: api }));
const logged = vi.hoisted(() => []);
vi.mock('@/lib/logging/Logger.js', () => ({ default: () => ({ child: () => ({ info: (e, d) => logged.push([e, d]), debug() {}, warn: (e, d) => logged.push([e, d]), error() {} }) }) }));
const notify = vi.hoisted(() => vi.fn());
vi.mock('@mantine/notifications', () => ({ notifications: { show: notify } }));

import AreaForm, { repricedOffers } from './AreaForm.jsx';
import PlumbingForm from './PlumbingForm.jsx';
import { AREAS } from './areas.js';
import { renderPage, settingsValue, draftValue } from '../testHarness.jsx';

const KEYS = AREAS.find((a) => a.id === 'plumbing').keys;
const MARKET = { mode: 'dry-run', currencies: { gold: {}, silver: {} }, quote_ttl_ms: 120000, jobs: { sweep_every_ms: 60000 } };
const CONFIG = { ...MARKET, price_rounding: 'up', identity: { intent_ttl_ms: 60000 } };

const page = () => renderPage(<AreaForm area="plumbing" title="Plumbing" keys={KEYS} Form={PlumbingForm} />);

beforeEach(() => {
  cleanup(); notify.mockReset(); logged.length = 0;
  Object.values(api.settings).forEach((f) => f.mockReset());
  api.settings.get.mockResolvedValue(settingsValue(MARKET, { defaultsUsed: ['price_rounding', 'identity.intent_ttl_ms', 'offers'], config: CONFIG }));
});

describe('AreaForm', () => {
  it('lists the keys on default for this area only, with the default value on the field', async () => {
    page();
    const hints = await screen.findByText('On default');
    const box = hints.closest('[role="alert"]') || hints.parentElement.parentElement;
    expect(within(box).getByText('price_rounding')).toBeInTheDocument();
    expect(within(box).queryByText('offers')).toBeNull();
    expect(screen.getByText('On default: up')).toBeInTheDocument();
    expect(screen.getByText('On default: 60000 ms')).toBeInTheDocument();
  });

  it('previews the area: sends every key of the area (null for the absent), shows changes, rates, prices and the repricing banner', async () => {
    page();
    fireEvent.change(await screen.findByLabelText('A quote holds for (s)'), { target: { value: '90' } });
    api.settings.draft.mockResolvedValue(draftValue({
      changed: ['quote_ttl_ms'],
      preview: { rates: [{ id: 'game-time', kind: 'formula', value: 1.2, error: null }], prices: [
        { offer: 'quick', label: 'Quick play', currency: 'silver', today: 20, saturday: 16, error: null },
        { offer: 'hour', label: 'Hour of play', currency: 'silver', today: 60, saturday: 48, error: null },
      ] },
      live: { prices: [{ offer: 'quick', currency: 'silver', today: 18 }, { offer: 'hour', currency: 'silver', today: 60 }] },
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await waitFor(() => expect(api.settings.draft).toHaveBeenCalledTimes(1));
    const [area, patch, baseRevision] = api.settings.draft.mock.calls[0];
    expect(area).toBe('plumbing');
    expect(baseRevision).toBe('r1');
    expect(Object.keys(patch).sort()).toEqual([...KEYS].sort());
    expect(patch.quote_ttl_ms).toBe(90000);
    expect(patch.jobs).toEqual({ sweep_every_ms: 60000 });
    expect(patch.identity).toBeNull();
    expect((await screen.findByText('quote_ttl_ms')).closest('[data-changed]')).toHaveAttribute('data-changed', 'quote_ttl_ms');
    expect(within(screen.getByLabelText('Rates now')).getByText('1.2')).toBeInTheDocument();
    const prices = screen.getByLabelText('Prices');
    expect(within(prices).getByText('Quick play')).toBeInTheDocument();
    expect(within(prices).getByTitle('16 silver')).toBeInTheDocument();
    expect(screen.getByText('This changes what 1 package costs now.')).toBeInTheDocument();
  });

  it('puts draft errors on their field and in the list', async () => {
    page();
    await screen.findByLabelText('A quote holds for (s)');
    api.settings.draft.mockResolvedValue(draftValue({ errors: [{ path: 'quote_ttl_ms', message: 'must be positive' }, { path: 'jobs', message: 'jobs must be a map' }] }));
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    const list = await screen.findByLabelText('Errors');
    expect(list).toHaveTextContent('quote_ttl_ms: must be positive');
    expect(list).toHaveTextContent('jobs: jobs must be a map');
    expect(screen.getByLabelText('A quote holds for (s)')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('must be positive')).toBeInTheDocument();
    // an invalid draft is not saved
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Fix the errors before saving.')).toBeInTheDocument();
    expect(api.settings.save).not.toHaveBeenCalled();
  });

  it('an edit made while a preview is in flight stays unpreviewed, and Save will not save past it', async () => {
    page();
    const field = await screen.findByLabelText('A quote holds for (s)');
    fireEvent.change(field, { target: { value: '90' } });
    let answer;
    api.settings.draft.mockImplementationOnce(() => new Promise((r) => { answer = r; }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.settings.draft).toHaveBeenCalledTimes(1));
    fireEvent.change(field, { target: { value: '45' } });
    answer(draftValue({ changed: ['quote_ttl_ms'] }));
    expect(await screen.findByText('edited since this preview')).toBeInTheDocument();
    expect(screen.getByText('You edited while the preview ran. Preview again, then save.')).toBeInTheDocument();
    expect(api.settings.save).not.toHaveBeenCalled();
    expect(field).toHaveValue('45');
    // the next Save drafts the newer edit
    api.settings.draft.mockResolvedValue(draftValue({ changed: ['quote_ttl_ms'] }));
    api.settings.save.mockResolvedValue({ ok: true, value: { revision: 'r2', historyNumber: 1, changed: ['quote_ttl_ms'], reloaded: true } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.settings.save).toHaveBeenCalledTimes(1));
    expect(api.settings.draft.mock.calls[1][1].quote_ttl_ms).toBe(45000);
  });

  it('a preview against settings that changed since loading is refused STALE_DRAFT and offers a reload', async () => {
    page();
    await screen.findByLabelText('A quote holds for (s)');
    api.settings.draft.mockResolvedValue({ ok: false, code: 'STALE_DRAFT', message: 'The settings changed since you loaded them.' });
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByText('Someone saved since you started — reload.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    await waitFor(() => expect(api.settings.get).toHaveBeenCalledTimes(2));
  });

  it('a whole section on default puts its fields on default', async () => {
    api.settings.get.mockResolvedValue(settingsValue(MARKET, { defaultsUsed: ['statements'], config: { ...CONFIG, statements: { printer: null, print_at_week_close: false } } }));
    page();
    expect(await screen.findByText('On default: false')).toBeInTheDocument();
  });

  it('saves: drafts the latest edits first, then saves and reloads', async () => {
    page();
    fireEvent.change(await screen.findByLabelText('A quote holds for (s)'), { target: { value: '90' } });
    api.settings.draft.mockResolvedValue(draftValue({ changed: ['quote_ttl_ms'] }));
    api.settings.save.mockResolvedValue({ ok: true, value: { revision: 'r2', historyNumber: 4, changed: ['quote_ttl_ms'], reloaded: true } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.settings.save).toHaveBeenCalledTimes(1));
    expect(api.settings.draft).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Saved (copy 4: quote_ttl_ms).')).toBeInTheDocument();
    await waitFor(() => expect(api.settings.get).toHaveBeenCalledTimes(2));
    expect(logged.map(([e]) => e)).toContain('economy.admin.settings.saved');
  });

  it('warns when the save was written but not reloaded', async () => {
    page();
    await screen.findByLabelText('A quote holds for (s)');
    api.settings.draft.mockResolvedValue(draftValue());
    api.settings.save.mockResolvedValue({ ok: true, value: { revision: 'r2', historyNumber: 1, changed: [], reloaded: false } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved, but the server did not reload it — restart to apply.')).toBeInTheDocument();
  });

  it('says which saved job timers apply after a restart', async () => {
    page();
    await screen.findByLabelText('A quote holds for (s)');
    api.settings.draft.mockResolvedValue(draftValue());
    api.settings.save.mockResolvedValue({ ok: true, value: { revision: 'r2', historyNumber: 1, changed: ['jobs.sweep_every_ms'], reloaded: true, restartNeeded: true, restartKeys: ['jobs.sweep_every_ms'] } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByTestId('restart-needed')).toHaveTextContent('jobs.sweep_every_ms is read when the backend starts, so it applies after a restart.');
  });

  it('a stale draft on save says someone saved, and Reload starts again from the live settings', async () => {
    page();
    await screen.findByLabelText('A quote holds for (s)');
    api.settings.draft.mockResolvedValue(draftValue());
    api.settings.save.mockResolvedValue({ ok: false, code: 'STALE_DRAFT', message: 'stale' });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Someone saved since you started — reload.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    await waitFor(() => expect(api.settings.get).toHaveBeenCalledTimes(2));
  });

  it('shows CONFIG_INVALID errors and the PRECONDITION message from the server', async () => {
    page();
    await screen.findByLabelText('A quote holds for (s)');
    api.settings.draft.mockResolvedValue(draftValue());
    api.settings.save.mockResolvedValueOnce({ ok: false, code: 'CONFIG_INVALID', message: 'the draft has errors', details: { errors: [{ path: 'parents', message: 'unknown person' }] } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByLabelText('Errors')).toHaveTextContent('parents: unknown person');
    api.settings.save.mockResolvedValueOnce({ ok: false, code: 'PRECONDITION', message: 'The market mode is changed in the economy config by the rollout runbook, not from the Admin.' });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('The market mode is changed in the economy config by the rollout runbook, not from the Admin.')).toBeInTheDocument();
  });

  it('says when a draft by someone else is open, and when it is stale; Discard deletes it', async () => {
    api.settings.get.mockResolvedValueOnce(settingsValue(MARKET, { draft: { baseRevision: 'r0', market: { ...MARKET, quote_ttl_ms: 1 }, areas: ['rates'], actor: 'grown-up', at: '2026-11-28T10:00:00Z', stale: true } }));
    page();
    expect(await screen.findByText('An old draft is open')).toBeInTheDocument();
    expect(screen.getByText(/grown-up started a draft \(rates\)/)).toBeInTheDocument();
    // a stale draft is not the starting point: the live value is
    expect(screen.getByLabelText('A quote holds for (s)')).toHaveValue('120');
    api.settings.discard.mockResolvedValue({ ok: true, value: { discarded: true } });
    fireEvent.click(screen.getByRole('button', { name: 'Discard draft' }));
    // a confirm first: discarding drops every area's edits
    expect(await screen.findByText(/This discards every area's edits in the draft \(rates\), not only Plumbing/)).toBeInTheDocument();
    expect(api.settings.discard).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Discard', hidden: true }));
    await waitFor(() => expect(api.settings.discard).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(api.settings.get).toHaveBeenCalledTimes(2));
  });

  it('starts from a current draft', async () => {
    api.settings.get.mockResolvedValue(settingsValue(MARKET, { draft: { baseRevision: 'r1', market: { ...MARKET, quote_ttl_ms: 30000 }, areas: ['plumbing'], actor: 'grown-up', at: '2026-11-28T10:00:00Z', stale: false } }));
    page();
    expect(await screen.findByText('A draft is open')).toBeInTheDocument();
    expect(screen.getByLabelText('A quote holds for (s)')).toHaveValue('30');
  });

  it('lists history and rolls back after a confirm', async () => {
    page();
    await screen.findByLabelText('A quote holds for (s)');
    api.settings.history.mockResolvedValue({ ok: true, value: [{ n: 2, savedAt: '2026-11-28T10:00:00Z', actor: 'grown-up', summary: 'quote_ttl_ms' }] });
    fireEvent.click(screen.getByRole('button', { name: 'History' }));
    const table = await screen.findByLabelText('Settings history');
    fireEvent.click(within(table).getByRole('button', { name: 'Rollback' }));
    expect(await screen.findByText(/Write copy 2 \(quote_ttl_ms\) back/)).toBeInTheDocument();
    expect(api.settings.rollback).not.toHaveBeenCalled();
    api.settings.rollback.mockResolvedValue({ ok: true, value: { revision: 'r3', historyNumber: 3, reloaded: true } });
    // the confirm sits over the drawer, which marks the page behind it hidden
    fireEvent.click(screen.getByRole('button', { name: 'Roll back', hidden: true }));
    await waitFor(() => expect(api.settings.rollback).toHaveBeenCalledWith(2));
    await waitFor(() => expect(notify).toHaveBeenCalledWith(expect.objectContaining({ title: 'Rolled back' })));
  });
});

describe('repricedOffers', () => {
  it('names each offer whose price today differs, including ones added or removed', () => {
    const preview = { prices: [{ offer: 'a', currency: 'silver', today: 2 }, { offer: 'b', currency: 'gold', today: 1 }, { offer: 'new', currency: 'silver', today: 5 }] };
    const live = { prices: [{ offer: 'a', currency: 'silver', today: 2 }, { offer: 'b', currency: 'gold', today: 0.5 }, { offer: 'gone', currency: 'silver', today: 1 }] };
    expect(repricedOffers(preview, live).sort()).toEqual(['b', 'gone', 'new']);
    expect(repricedOffers(preview, null)).toEqual([]);
  });
});

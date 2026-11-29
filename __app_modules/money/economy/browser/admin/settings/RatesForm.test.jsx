import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';

const api = vi.hoisted(() => ({ settings: { get: vi.fn(), draft: vi.fn(), discard: vi.fn(), save: vi.fn(), history: vi.fn(), rollback: vi.fn() } }));
vi.mock('../economyAdminApi.js', () => ({ economyAdminApi: api }));
vi.mock('@/lib/logging/Logger.js', () => ({ default: () => ({ child: () => ({ info() {}, debug() {}, warn() {}, error() {} }) }) }));
vi.mock('@mantine/notifications', () => ({ notifications: { show: vi.fn() } }));

import AreaForm from './AreaForm.jsx';
import RatesForm, { withKind } from './RatesForm.jsx';
import { renderPage, settingsValue, draftValue } from '../testHarness.jsx';

const MARKET = {
  mode: 'dry-run',
  price_sources: {
    base: { kind: 'schedule', unit: 'silver/min', rules: [{ day_type: ['weekend'], value: 0.8 }, { default: true, value: 1 }] },
    'silver-to-gold': { kind: 'fixed', value: 0.1 },
    spy: { kind: 'feed', provider: 'stooq', symbol: 'spy.us', max_age_ms: 5400000, hours: 'market' },
  },
};
const page = () => renderPage(<AreaForm area="rates" title="Rates" keys={['price_sources']} Form={RatesForm} />);
const row = (id) => document.querySelector(`[data-row="${id}"]`);
const previewPatch = async () => {
  api.settings.draft.mockResolvedValue(draftValue({ changed: ['price_sources'] }));
  fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
  await waitFor(() => expect(api.settings.draft).toHaveBeenCalled());
  return api.settings.draft.mock.calls.at(-1)[1];
};

beforeEach(() => {
  cleanup(); Object.values(api.settings).forEach((f) => f.mockReset());
  api.settings.get.mockResolvedValue(settingsValue(MARKET));
});

describe('RatesForm', () => {
  it('edits a fixed value and a schedule rule, and drafts the whole price_sources map', async () => {
    page();
    await screen.findByDisplayValue('silver-to-gold');
    fireEvent.change(within(row('silver-to-gold')).getByLabelText('Value'), { target: { value: '0.2' } });
    const weekend = within(row('base')).getAllByLabelText('Value')[0];
    fireEvent.change(weekend, { target: { value: '0.7' } });
    const patch = await previewPatch();
    expect(patch.price_sources['silver-to-gold']).toEqual({ kind: 'fixed', value: 0.2 });
    expect(patch.price_sources.base.rules[0]).toEqual({ day_type: ['weekend'], value: 0.7 });
    expect(patch.price_sources.base.rules[1]).toEqual({ default: true, value: 1 });
    expect(patch.price_sources.spy).toEqual(MARKET.price_sources.spy);
  });

  it('adds a peg to another source and removes a source', async () => {
    page();
    await screen.findByDisplayValue('base');
    fireEvent.click(screen.getByRole('button', { name: 'Add source' }));
    const added = row('new-rate');
    fireEvent.change(within(added).getByLabelText('Price sources id'), { target: { value: 'gold-rate' } });
    fireEvent.click(within(row('gold-rate')).getByRole('textbox', { name: 'Kind' }));
    fireEvent.click(await screen.findByRole('option', { name: 'peg' }));
    fireEvent.click(within(row('gold-rate')).getByRole('textbox', { name: 'Pegged to' }));
    fireEvent.click(await screen.findByRole('option', { name: 'base' }));
    fireEvent.change(within(row('gold-rate')).getByLabelText('Factor'), { target: { value: '0.1' } });
    fireEvent.click(within(row('spy')).getByRole('button', { name: 'Remove spy' }));
    const patch = await previewPatch();
    expect(patch.price_sources['gold-rate']).toEqual({ kind: 'peg', of: 'base', factor: 0.1 });
    expect(patch.price_sources.spy).toBeUndefined();
    expect(Object.keys(patch.price_sources)).toEqual(['base', 'silver-to-gold', 'gold-rate']);
  });

  it('does not merge two sources when a rename hits an id that is taken', async () => {
    page();
    await screen.findByDisplayValue('base');
    const id = within(row('spy')).getByLabelText('Price sources id');
    fireEvent.change(id, { target: { value: 'base' } });
    expect(await screen.findByText('Another row has this id')).toBeInTheDocument();
    const patch = await previewPatch();
    expect(Object.keys(patch.price_sources)).toEqual(['base', 'silver-to-gold', 'spy']);
    expect(patch.price_sources.base).toEqual(MARKET.price_sources.base);
  });

  it('writes a one-sided clamp with null on the open side', async () => {
    api.settings.get.mockResolvedValue(settingsValue({ ...MARKET, price_sources: { f: { kind: 'formula', expr: '2 * 3' } } }));
    page();
    fireEvent.change(await screen.findByLabelText('Clamp min'), { target: { value: '0.5' } });
    expect((await previewPatch()).price_sources.f.clamp).toEqual([0.5, null]);
  });

  it('shows the feed fields for its provider', async () => {
    page();
    await screen.findByDisplayValue('spy');
    expect(within(row('spy')).getByLabelText('Symbol')).toHaveValue('spy.us');
    expect(within(row('spy')).queryByLabelText('Pair')).toBeNull();
  });

  it('changing kind drops the fields of the old kind', () => {
    expect(withKind({ kind: 'fixed', value: 1, unit: 'x' }, 'formula')).toEqual({ kind: 'formula', unit: 'x' });
    expect(withKind({ kind: 'feed', provider: 'static', value: 3 }, 'fixed')).toEqual({ kind: 'fixed', value: 3 });
  });
});

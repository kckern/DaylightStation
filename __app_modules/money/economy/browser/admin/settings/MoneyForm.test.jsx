import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';

const api = vi.hoisted(() => ({ settings: { get: vi.fn(), draft: vi.fn(), discard: vi.fn(), save: vi.fn(), history: vi.fn(), rollback: vi.fn() } }));
vi.mock('../economyAdminApi.js', () => ({ economyAdminApi: api }));
vi.mock('@/lib/logging/Logger.js', () => ({ default: () => ({ child: () => ({ info() {}, debug() {}, warn() {}, error() {} }) }) }));
vi.mock('@mantine/notifications', () => ({ notifications: { show: vi.fn() } }));

import AreaForm from './AreaForm.jsx';
import MoneyForm from './MoneyForm.jsx';
import { renderPage, settingsValue, draftValue } from '../testHarness.jsx';

const MARKET = {
  mode: 'dry-run',
  price_sources: { 'silver-to-gold': { kind: 'fixed', value: 0.1 } },
  currencies: {
    silver: { precision: 0, display: { name: 'Silver' }, conversion: { to: 'gold', when: 'week-close', rate: { source: 'silver-to-gold' } }, cash_out: false },
    gold: { precision: 6, display: { name: 'Gold' }, cash_out: { tranches: ['earned'] } },
    gems: { precision: 0, types: { 'green-week': { value: { settle_to: 'gold', rate: 1 } } } },
  },
  tranches: { spend_order: ['purchased', 'gift', 'migrated', 'returns', 'earned'], transfer_lands_as: 'gift' },
  week: { closes: { weekday: 0, hour: 23 } },
};
const page = () => renderPage(<AreaForm area="money" title="Money" keys={['currencies', 'tranches', 'week']} Form={MoneyForm} />);
const row = (id) => document.querySelector(`[data-row="${id}"]`);
const previewPatch = async () => {
  api.settings.draft.mockResolvedValue(draftValue());
  fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
  await waitFor(() => expect(api.settings.draft).toHaveBeenCalled());
  return api.settings.draft.mock.calls.at(-1)[1];
};

beforeEach(() => {
  cleanup(); Object.values(api.settings).forEach((f) => f.mockReset());
  api.settings.get.mockResolvedValue(settingsValue(MARKET));
});

describe('MoneyForm', () => {
  it('edits a currency, reorders the spend order and moves the week close, keeping gem types', async () => {
    page();
    await screen.findByDisplayValue('Gold');
    fireEvent.change(within(row('gold')).getByLabelText('Precision (decimals)'), { target: { value: '4' } });
    fireEvent.click(screen.getByRole('button', { name: 'Move earned up' }));
    fireEvent.click(screen.getByRole('textbox', { name: 'Day' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Sat' }));
    const patch = await previewPatch();
    expect(patch.currencies.gold.precision).toBe(4);
    expect(patch.currencies.gems.types).toEqual(MARKET.currencies.gems.types);
    expect(patch.tranches.spend_order).toEqual(['purchased', 'gift', 'migrated', 'earned', 'returns']);
    expect(patch.week).toEqual({ closes: { weekday: 6, hour: 23 } });
  });

  it('turns cash-out off when no tranche is left, and on again with one', async () => {
    page();
    await screen.findByDisplayValue('Gold');
    const label = 'Tranches that can become real money (none: never cashes out)';
    // Backspace in an empty search removes the last chosen tranche
    fireEvent.keyDown(within(row('gold')).getByRole('textbox', { name: label }), { key: 'Backspace' });
    expect((await previewPatch()).currencies.gold.cash_out).toBe(false);
    fireEvent.click(within(row('silver')).getByRole('textbox', { name: label }));
    fireEvent.click(await screen.findByRole('option', { name: 'earned' }));
    expect((await previewPatch()).currencies.silver.cash_out).toEqual({ tranches: ['earned'] });
  });
});

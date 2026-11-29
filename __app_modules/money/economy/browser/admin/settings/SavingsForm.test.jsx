import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';

const api = vi.hoisted(() => ({ settings: { get: vi.fn(), draft: vi.fn(), discard: vi.fn(), save: vi.fn(), history: vi.fn(), rollback: vi.fn() } }));
vi.mock('../economyAdminApi.js', () => ({ economyAdminApi: api }));
vi.mock('@/lib/logging/Logger.js', () => ({ default: () => ({ child: () => ({ info() {}, debug() {}, warn() {}, error() {} }) }) }));
vi.mock('@mantine/notifications', () => ({ notifications: { show: vi.fn() } }));

import AreaForm from './AreaForm.jsx';
import SavingsForm from './SavingsForm.jsx';
import { renderPage, settingsValue, draftValue } from '../testHarness.jsx';

const MARKET = {
  mode: 'dry-run',
  currencies: { gold: {} },
  price_sources: { 'savings-rate': { kind: 'fixed', value: 0.01 }, sp500: { kind: 'feed', provider: 'stooq', symbol: 'spy.us' } },
  deposit_offers: { 'savings-4w': { label: 'Savings, 4 weeks', currency: 'gold', term: '4w', early_withdrawal: { mode: 'forbidden' } } },
  investing: { enabled: true, max_percent_of_balance: 30 },
};
const page = () => renderPage(<AreaForm area="savings" title="Savings" keys={['deposit_offers', 'assets', 'investing']} Form={SavingsForm} />);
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

describe('SavingsForm', () => {
  it('allows early withdrawal with a percent penalty, adds an asset and edits investing limits', async () => {
    page();
    await screen.findByDisplayValue('savings-4w');
    const d = row('savings-4w');
    fireEvent.click(within(d).getByRole('textbox', { name: 'Early withdrawal' }));
    fireEvent.click(await screen.findByRole('option', { name: 'With a penalty' }));
    fireEvent.click(within(row('savings-4w')).getByRole('textbox', { name: 'Forfeit' }));
    fireEvent.click(await screen.findByRole('option', { name: 'A percent' }));
    fireEvent.change(within(row('savings-4w')).getByLabelText('Percent'), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add asset' }));
    fireEvent.click(within(row('new-asset')).getByRole('textbox', { name: 'Price source' }));
    fireEvent.click(await screen.findByRole('option', { name: 'sp500' }));
    fireEvent.change(screen.getByLabelText('Share of balance, at most (%)'), { target: { value: '25' } });
    const patch = await previewPatch();
    expect(patch.deposit_offers['savings-4w'].early_withdrawal).toEqual({ mode: 'penalty', forfeit: 'percent', percent: 10 });
    expect(patch.assets).toEqual({ 'new-asset': { name: 'New asset', source: 'sp500' } });
    expect(patch.investing).toEqual({ enabled: true, max_percent_of_balance: 25 });
  });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, cleanup, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({ settings: { get: vi.fn(), draft: vi.fn(), discard: vi.fn(), save: vi.fn(), history: vi.fn(), rollback: vi.fn() } }));
vi.mock('../economyAdminApi.js', () => ({ economyAdminApi: api }));
vi.mock('@/lib/logging/Logger.js', () => ({ default: () => ({ child: () => ({ info() {}, debug() {}, warn() {}, error() {} }) }) }));
vi.mock('@mantine/notifications', () => ({ notifications: { show: vi.fn() } }));

import AreaForm from './AreaForm.jsx';
import MoneyMovementForm from './MoneyMovementForm.jsx';
import { renderPage, settingsValue, draftValue } from '../testHarness.jsx';

const KEYS = ['transfers', 'pools', 'cash_in', 'cash_out', 'reserve', 'certificate', 'redemption'];
const MARKET = {
  mode: 'dry-run',
  currencies: { silver: {}, gold: {} },
  price_sources: { 'gold-to-usd': { kind: 'fixed', value: 0.1 } },
  transfers: { enabled: true, limits: { per_transfer: { silver: 50, gold: 20 } } },
  cash_out: { enabled: true, currency: 'gold', certificate: { printer: 'downstairs' } },
};
const page = () => renderPage(<AreaForm area="money-movement" title="Money movement" keys={KEYS} Form={MoneyMovementForm} />);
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

describe('MoneyMovementForm', () => {
  it('edits gift limits per coin, the cash-out limits and certificate, and the redemption scanners', async () => {
    page();
    fireEvent.change(await screen.findByLabelText('Per gift, at most: gold'), { target: { value: '10' } });
    fireEvent.change(screen.getByLabelText('Per gift, at most: silver'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('A grown-up approves gifts over: silver'), { target: { value: '30' } });
    fireEvent.change(screen.getByLabelText('Per week, at most ($)'), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText('Certificate expires'), { target: { value: '60d' } });
    const scanners = screen.getByRole('textbox', { name: 'Scanners that pay a certificate out' });
    fireEvent.change(scanners, { target: { value: 'garage-scanner' } });
    fireEvent.keyDown(scanners, { key: 'Enter' });
    const patch = await previewPatch();
    expect(patch.transfers).toEqual({ enabled: true, limits: { per_transfer: { gold: 10 } }, parent_approval_over: { silver: 30 } });
    expect(patch.cash_out).toEqual({ enabled: true, currency: 'gold', max_per_week_usd: 5, certificate: { printer: 'downstairs', expires: '60d' } });
    expect(patch.redemption).toEqual({ scanners: ['garage-scanner'] });
    expect(patch.pools).toBeNull();
  });
});

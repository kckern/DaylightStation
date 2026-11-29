import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, cleanup, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({
  overview: vi.fn(),
  settings: { get: vi.fn(), draft: vi.fn(), discard: vi.fn(), save: vi.fn(), history: vi.fn(), rollback: vi.fn() },
  earnRules: { get: vi.fn(), replace: vi.fn(), history: vi.fn(), whatIf: vi.fn() },
}));
vi.mock('../economyAdminApi.js', () => ({ economyAdminApi: api }));
vi.mock('@/lib/logging/Logger.js', () => ({ default: () => ({ child: () => ({ info() {}, debug() {}, warn() {}, error() {} }) }) }));
vi.mock('@mantine/notifications', () => ({ notifications: { show: vi.fn() } }));

import EconomySettings from './EconomySettings.jsx';
import { renderPage, settingsValue } from '../testHarness.jsx';

const MARKET = { mode: 'dry-run', price_sources: { base: { kind: 'fixed', value: 1 } }, currencies: { silver: {} } };

beforeEach(() => {
  cleanup();
  Object.values(api.settings).forEach((f) => f.mockReset());
  Object.values(api.earnRules).forEach((f) => f.mockReset());
  api.settings.get.mockResolvedValue(settingsValue(MARKET));
  api.earnRules.get.mockResolvedValue({ ok: true, value: { ruleset: { revision: 0, rules: [], users: {} }, kinds: ['day-met'] } });
  api.overview.mockResolvedValue({ ok: true, value: { kids: [], roster: [] } });
});

describe('EconomySettings', () => {
  it('opens the area named in the route, and a tab navigates to its own route', async () => {
    renderPage(<EconomySettings />, { path: '/admin/economy/settings/:area', at: '/admin/economy/settings/rates' });
    expect(await screen.findByText('Price sources')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Rates' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(screen.getByRole('tab', { name: 'Earning' }));
    await waitFor(() => expect(api.earnRules.get).toHaveBeenCalled());
    expect(await screen.findByLabelText('Earn rules')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Earning' })).toHaveAttribute('aria-selected', 'true');
  });

  it('falls back to Money for /settings or an unknown area, and has no tab for the mode', async () => {
    renderPage(<EconomySettings />, { path: '/admin/economy/settings/:area', at: '/admin/economy/settings/mode' });
    expect(await screen.findByText('Currencies')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Money' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('tab', { name: /mode/i })).toBeNull();
  });
});

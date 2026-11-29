import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, cleanup } from '@testing-library/react';

const api = vi.hoisted(() => ({ overview: vi.fn() }));
vi.mock('../economyAdminApi.js', () => ({ economyAdminApi: api }));
const logged = vi.hoisted(() => []);
vi.mock('@/lib/logging/Logger.js', () => ({ default: () => ({ child: () => ({ info: (e) => logged.push(e), debug() {}, warn() {}, error() {} }) }) }));
vi.mock('@mantine/notifications', () => ({ notifications: { show: vi.fn() } }));

import EconomyOverview from './EconomyOverview.jsx';
import { renderPage } from '../testHarness.jsx';

const BASE = {
  mode: 'dry-run', valid: false, errors: ['offers.gt-15: price source missing'], defaultsUsed: ['metered.warnings', 'cash_out.certificate.expires'],
  kids: [{ person: 'kid-one', name: 'Kid One', exact: { gold: 12.345678, silver: 30 } }],
  approvals: [], reserveUsd: 42.5, openCertificates: [], promisedInterest: { gold: 0.25 },
  openGrants: [{ id: 'g1', device: 'garage-pc', product: 'game-time', unlimited: false, remainingMs: 600000, participants: [{ person: 'kid-one' }] }],
  switches: { spending_paused: false }, integrity: [], ledgerStore: 'journal',
};

beforeEach(() => { cleanup(); api.overview.mockReset(); logged.length = 0; });

describe('EconomyOverview', () => {
  it('shows mode, config errors, defaults, reserve, games and exact balances', async () => {
    api.overview.mockResolvedValue({ ok: true, value: BASE });
    renderPage(<EconomyOverview />);
    expect(await screen.findByLabelText('Market mode')).toHaveTextContent('dry-run');
    expect(screen.getByText('Config invalid')).toBeInTheDocument();
    expect(screen.getByText('offers.gt-15: price source missing')).toBeInTheDocument();
    expect(screen.getByText('2 settings fall back to a default.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    expect(screen.getByText('metered.warnings')).toBeInTheDocument();
    expect(screen.getByText('No problems')).toBeInTheDocument();
    expect(screen.getByText('$42.50')).toBeInTheDocument();
    expect(screen.getByText('garage-pc')).toBeInTheDocument();
    expect(screen.getByText('Ledger: journal')).toBeInTheDocument();
    // gold to two decimals, the full figure in the title
    const gold = screen.getByTitle('12.345678 gold');
    expect(gold).toHaveTextContent('12.35');
    expect(screen.getByRole('link', { name: 'Rollout' })).toHaveAttribute('href', '/admin/economy/rollout');
    expect(logged).toContain('economy.admin.overview.mounted');
  });

  it('lists integrity problems and hides the rollout link when live', async () => {
    api.overview.mockResolvedValue({ ok: true, value: { ...BASE, mode: 'live', valid: true, errors: [], pendingRestart: true, integrity: [{ code: 'ESCROW_MISMATCH', account: 'escrow:cert:c1:gold', balance: 3, expected: 4 }] } });
    renderPage(<EconomyOverview />);
    expect(await screen.findByText('ESCROW_MISMATCH')).toBeInTheDocument();
    expect(screen.getByText('escrow:cert:c1:gold')).toBeInTheDocument();
    expect(screen.queryByText('No problems')).toBeNull();
    expect(screen.getByText('Ledger change waits for a restart')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Rollout' })).toBeNull();
  });

  it('offers a retry when the overview will not load', async () => {
    api.overview.mockResolvedValueOnce({ ok: false, code: 'ERROR', message: 'down' });
    api.overview.mockResolvedValueOnce({ ok: true, value: BASE });
    renderPage(<EconomyOverview />);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByLabelText('Market mode')).toBeInTheDocument();
  });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, cleanup } from '@testing-library/react';

const api = vi.hoisted(() => ({ overview: vi.fn(), checkIntegrity: vi.fn() }));
vi.mock('../economyAdminApi.js', () => ({ economyAdminApi: api }));
const logged = vi.hoisted(() => []);
vi.mock('@/lib/logging/Logger.js', () => ({ default: () => ({ child: () => ({ info: (e) => logged.push(e), debug() {}, warn() {}, error() {} }) }) }));
vi.mock('@mantine/notifications', () => ({ notifications: { show: vi.fn() } }));

import EconomyOverview from './EconomyOverview.jsx';
import { renderPage } from '../testHarness.jsx';

const BASE = {
  mode: 'dry-run', valid: false, errors: [{ path: 'offers.gt-15.price.silver.source', message: 'unknown price source gt' }], defaultsUsed: ['metered.warnings', 'cash_out.certificate.expires'],
  kids: [{ person: 'kid-one', name: 'Kid One', exact: { gold: 12.345678, silver: 30 } }],
  approvals: [], reserveUsd: 42.5, openCertificates: [], promisedInterest: { gold: 0.25 },
  openGrants: [{ id: 'g1', device: 'garage-pc', product: 'game-time', unlimited: false, remainingMs: 600000, participants: [{ person: 'kid-one' }] }],
  switches: { spending_paused: false }, integrity: [], integrityCheckedAt: '2026-11-29T08:00:00Z', ledgerStore: 'journal',
};

beforeEach(() => { cleanup(); api.overview.mockReset(); api.checkIntegrity.mockReset(); logged.length = 0; });

describe('EconomyOverview', () => {
  it('shows mode, config errors, defaults, reserve, games and exact balances', async () => {
    api.overview.mockResolvedValue({ ok: true, value: BASE });
    renderPage(<EconomyOverview />);
    expect(await screen.findByLabelText('Market mode')).toHaveTextContent('dry-run');
    expect(screen.getByText('Config invalid')).toBeInTheDocument();
    expect(screen.getByText('offers.gt-15.price.silver.source').closest('li')).toHaveTextContent('offers.gt-15.price.silver.source: unknown price source gt');
    expect(screen.getByText('2 settings fall back to a default.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    expect(screen.getByText('metered.warnings')).toBeInTheDocument();
    expect(screen.getByText('No problems')).toBeInTheDocument();
    expect(screen.getByText('$42.50')).toBeInTheDocument();
    expect(screen.getByText('garage-pc')).toBeInTheDocument();
    expect(screen.getByText('Ledger: journal')).toBeInTheDocument();
    // the exact figure, never cut
    const gold = screen.getByTitle('12.345678 gold');
    expect(gold).toHaveTextContent('12.345678');
    expect(screen.getByRole('link', { name: 'Rollout' })).toHaveAttribute('href', '/admin/economy/rollout');
    expect(logged).toContain('economy.admin.overview.mounted');
  });

  it('says the figures are the journal\'s while the ledger is still per-user, and not once it is the journal', async () => {
    api.overview.mockResolvedValue({ ok: true, value: { ...BASE, ledgerStore: 'per-user' } });
    renderPage(<EconomyOverview />);
    expect(await screen.findByTestId('ledger-not-switched')).toHaveTextContent("Children's coins are still in the per-user ledgers. These figures are the journal's until the ledger switch");
    cleanup();
    api.overview.mockResolvedValue({ ok: true, value: BASE });
    renderPage(<EconomyOverview />);
    await screen.findByLabelText('Market mode');
    expect(screen.queryByTestId('ledger-not-switched')).toBeNull();
  });

  it('shows when integrity was last checked, and Check now runs a fresh check into the table', async () => {
    api.overview.mockResolvedValue({ ok: true, value: BASE });
    renderPage(<EconomyOverview />);
    expect(await screen.findByText(`Checked ${new Date('2026-11-29T08:00:00Z').toLocaleString()}`)).toBeInTheDocument();
    api.checkIntegrity.mockResolvedValue({ ok: true, value: { problems: [{ code: 'ZERO_SUM', account: 'house:mint:gold' }], checkedAt: '2026-11-29T09:30:00Z' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check now' }));
    expect(await screen.findByText('ZERO_SUM')).toBeInTheDocument();
    expect(api.checkIntegrity).toHaveBeenCalledTimes(1);
    expect(screen.getByText(`Checked ${new Date('2026-11-29T09:30:00Z').toLocaleString()}`)).toBeInTheDocument();
    expect(screen.queryByText('No problems')).toBeNull();
  });

  it('says when integrity has not been checked yet', async () => {
    api.overview.mockResolvedValue({ ok: true, value: { ...BASE, integrityCheckedAt: null } });
    renderPage(<EconomyOverview />);
    expect(await screen.findByText('Not checked yet')).toBeInTheDocument();
  });

  it('says the reserve is not tracked when there is none', async () => {
    api.overview.mockResolvedValue({ ok: true, value: { ...BASE, reserveUsd: null } });
    renderPage(<EconomyOverview />);
    expect(await screen.findByText('Not tracked')).toBeInTheDocument();
    expect(screen.queryByText('$0.00')).toBeNull();
  });

  it('lists integrity problems and hides the rollout note when live', async () => {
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

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';

const api = vi.hoisted(() => ({ overview: vi.fn(), rollout: vi.fn(), migration: { get: vi.fn(), apply: vi.fn() } }));
vi.mock('../economyAdminApi.js', () => ({ economyAdminApi: api }));
vi.mock('@/lib/logging/Logger.js', () => ({ default: () => ({ child: () => ({ info() {}, debug() {}, warn() {}, error() {} }) }) }));
vi.mock('@mantine/notifications', () => ({ notifications: { show: vi.fn() } }));

import EconomyRollout from './EconomyRollout.jsx';
import { renderPage } from '../testHarness.jsx';

const IDS = ['plan_clean', 'migrated', 'ledger_journal', 'market_live', 'paid_play', 'bank_tile', 'tv_enforcement'];
const STEPS = IDS.map((id, i) => ({ id, done: i < 2, how: `how to do ${id}` }));
const PLAN = {
  status: { appliedAt: '2026-11-20T10:00:00Z' },
  plan: { users: [
    { userId: 'kid-one', entries: 12, transactions: 10, markers: 2, alreadyMigrated: 10, legacy: { gold: 3, silver: 40 }, journal: { gold: 3, silver: 40 }, differences: [] },
    { userId: 'kid-two', entries: 5, transactions: 5, markers: 0, alreadyMigrated: 2, legacy: { gold: 1, silver: 9 }, journal: { gold: 1, silver: 4 }, differences: [{ currency: 'silver', legacy: 9, journal: 4 }] },
  ] },
};

beforeEach(() => {
  cleanup();
  for (const f of [api.overview, api.rollout, api.migration.get, api.migration.apply]) f.mockReset();
  api.overview.mockResolvedValue({ ok: true, value: { kids: [], roster: [{ person: 'kid-one', name: 'Kid One' }, { person: 'kid-two', name: 'Kid Two' }] } });
  api.rollout.mockResolvedValue({ ok: true, value: { steps: STEPS, pendingRestart: true } });
});

describe('EconomyRollout', () => {
  it('lists the seven steps in order with their state and how, and the restart banner', async () => {
    renderPage(<EconomyRollout />);
    const table = await screen.findByLabelText('Rollout steps');
    const rows = [...table.querySelectorAll('[data-step]')];
    expect(rows.map((r) => r.getAttribute('data-step'))).toEqual(IDS);
    expect(rows[0]).toHaveTextContent('done');
    expect(rows[2]).toHaveTextContent('not done');
    expect(rows[3]).toHaveTextContent('how to do market_live');
    expect(screen.getByText('A ledger change waits for a restart')).toBeInTheDocument();
    expect(screen.getByText(/deliberate config edits \(see the runbook\)/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /live|switch/i })).toBeNull();
  });

  it('shows the migration plan per child with differences highlighted', async () => {
    api.migration.get.mockResolvedValue({ ok: true, value: PLAN });
    renderPage(<EconomyRollout />);
    fireEvent.click(await screen.findByRole('button', { name: 'Migration plan' }));
    const plan = await screen.findByLabelText('Migration plan');
    const two = plan.querySelector('[data-user="kid-two"]');
    expect(two).toHaveTextContent('2 of 5');
    expect(two).toHaveTextContent('silver: 9 vs 4');
    expect(two.querySelectorAll('[data-differs="true"]')).toHaveLength(2);
    expect(plan.querySelector('[data-user="kid-one"]')).toHaveTextContent('none');
    expect(within(plan).getByText('Kid Two')).toBeInTheDocument();
  });

  it('applies the migration after a confirm, then refreshes', async () => {
    api.migration.get.mockResolvedValue({ ok: true, value: PLAN });
    api.migration.apply.mockResolvedValue({ ok: true, value: [{ userId: 'kid-two', posted: 3, markers: 0 }] });
    renderPage(<EconomyRollout />);
    // nothing to apply against until the plan is on screen
    expect(await screen.findByRole('button', { name: 'Apply migration' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Migration plan' }));
    await screen.findByLabelText('Migration plan');
    fireEvent.click(screen.getByRole('button', { name: 'Apply migration' }));
    const modal = await screen.findByRole('dialog', { name: 'Apply the migration?' });
    expect(modal).toHaveTextContent('Moves the per-user ledgers into the household journal');
    expect(modal).toHaveTextContent('does NOT switch the ledger');
    const differing = within(modal).getByLabelText('Children with differences');
    expect(differing).toHaveTextContent('Kid Two: silver 9 vs 4');
    expect(differing).not.toHaveTextContent('Kid One');
    expect(api.migration.apply).not.toHaveBeenCalled();
    fireEvent.click(within(modal).getByRole('button', { name: 'Apply migration' }));
    await waitFor(() => expect(api.migration.apply).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('Kid Two: 3 posted, 0 markers')).toBeInTheDocument();
    await waitFor(() => expect(api.migration.get).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(api.rollout).toHaveBeenCalledTimes(2));
  });

  it('says the migration is not available when the server answers 503', async () => {
    api.migration.get.mockResolvedValue({ ok: false, status: 503, code: 'NO_MIGRATION', message: 'the migration is not available on this server' });
    renderPage(<EconomyRollout />);
    fireEvent.click(await screen.findByRole('button', { name: 'Migration plan' }));
    expect(await screen.findByText('Migration not available on this server')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply migration' })).toBeDisabled();
  });

  it('reports any other plan failure as a failure, not as unavailable', async () => {
    api.migration.get.mockResolvedValue({ ok: false, status: 503, code: 'OFFLINE', message: 'the server is unreachable' });
    renderPage(<EconomyRollout />);
    fireEvent.click(await screen.findByRole('button', { name: 'Migration plan' }));
    expect(await screen.findByText('Migration plan failed')).toBeInTheDocument();
    expect(screen.getByText('the server is unreachable')).toBeInTheDocument();
    expect(screen.queryByText('Migration not available on this server')).toBeNull();
  });
});

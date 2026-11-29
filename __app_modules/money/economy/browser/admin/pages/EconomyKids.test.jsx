import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, cleanup, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({
  overview: vi.fn(), kid: vi.fn(),
  corrections: { plan: vi.fn(), apply: vi.fn() },
  waiting: { freeGrant: vi.fn() },
}));
vi.mock('../economyAdminApi.js', () => ({ economyAdminApi: api }));
const logged = vi.hoisted(() => []);
vi.mock('@/lib/logging/Logger.js', () => ({ default: () => ({ child: () => ({ info: (e, d) => logged.push([e, d]), debug() {}, warn() {}, error() {} }) }) }));
const notify = vi.hoisted(() => vi.fn());
vi.mock('@mantine/notifications', () => ({ notifications: { show: notify } }));

import EconomyKids from './EconomyKids.jsx';
import { renderPage } from '../testHarness.jsx';

const KID = {
  person: 'kid-one', name: 'Kid One', mode: 'live',
  currencies: { gold: { name: 'Gold' }, silver: { name: 'Silver' } },
  exact: { gold: 3.456, silver: 20 }, balances: { gold: 3, silver: 20 },
  tranches: { gold: { earned: 3, gift: 0.456, _cashable: 3 }, silver: { earned: 20 } },
  products: { 'game-time': { kind: 'metered', label: 'Game time', available: 45 } },
  deposits: [{ id: 'd1', offer: 'four-week', currency: 'gold', balance: 5, principal: 5, maturesAt: '2026-12-20T00:00:00Z' }],
  positions: [], instruments: [{ id: 'c1', kind: 'certificate', state: 'issued', amount: { usd: 2, coins: 8, currency: 'gold' } }],
  history: [{ id: 't1', at: '2026-11-28T10:00:00Z', text: '+5 silver · Earned' }],
  statement: { lines: ['Earned: 5 silver'] },
};

const kidPage = () => renderPage(<EconomyKids />, { path: '/admin/economy/kids/:id', at: '/admin/economy/kids/kid-one' });

beforeEach(() => {
  cleanup(); logged.length = 0; notify.mockReset();
  api.overview.mockReset(); api.kid.mockReset(); api.corrections.plan.mockReset(); api.corrections.apply.mockReset(); api.waiting.freeGrant.mockReset();
  api.kid.mockResolvedValue({ ok: true, value: KID });
});

describe('EconomyKids', () => {
  it('lists every roster child with exact balances (zero when they have none) linking to their page', async () => {
    api.overview.mockResolvedValue({ ok: true, value: {
      kids: [{ person: 'kid-one', name: 'Kid One', exact: { gold: 1.5, silver: 7 } }],
      roster: [{ person: 'kid-one', name: 'Kid One' }, { person: 'kid-two', name: 'Kid Two' }],
    } });
    renderPage(<EconomyKids />, { path: '/admin/economy/kids', at: '/admin/economy/kids' });
    expect(await screen.findByText('Kid Two')).toBeInTheDocument();
    expect(screen.getByTitle('1.5 gold')).toHaveTextContent('1.50');
    expect(screen.getByTitle('0 gold')).toHaveTextContent('0.00');
    expect(screen.getByTitle('0 silver')).toHaveTextContent('0');
    expect(screen.getByText('Kid One').closest('a')).toHaveAttribute('href', '/admin/economy/kids/kid-one');
    expect(screen.getByText('Kid Two').closest('a')).toHaveAttribute('href', '/admin/economy/kids/kid-two');
  });

  it('the list and one child say the figures are the journal\'s before the ledger switch', async () => {
    api.overview.mockResolvedValue({ ok: true, value: { kids: [], roster: [{ person: 'kid-one', name: 'Kid One' }], ledgerStore: 'per-user' } });
    renderPage(<EconomyKids />, { path: '/admin/economy/kids', at: '/admin/economy/kids' });
    expect(await screen.findByTestId('ledger-not-switched')).toBeInTheDocument();
    cleanup();
    api.kid.mockResolvedValue({ ok: true, value: { ...KID, ledgerStore: 'per-user' } });
    kidPage();
    expect(await screen.findByTestId('ledger-not-switched')).toBeInTheDocument();
  });

  it('one child before the ledger switch: Adjust is not offered', async () => {
    api.kid.mockResolvedValue({ ok: true, value: { ...KID, ledgerStore: 'per-user' } });
    kidPage();
    expect(await screen.findByRole('button', { name: 'Adjust…' })).toBeDisabled();
  });

  it('shows one child: balances by tranche, game time, savings, certificates, history', async () => {
    kidPage();
    expect(await screen.findByText('Game time: 45 min')).toBeInTheDocument();
    expect(api.kid).toHaveBeenCalledWith('kid-one');
    expect(screen.getByTitle('3.456 gold')).toHaveTextContent('3.456');
    expect(screen.getByTitle('0.456 gold')).toBeInTheDocument();
    expect(screen.getByText('four-week')).toBeInTheDocument();
    expect(screen.getByText(/\$2\.00/)).toBeInTheDocument();
    expect(screen.getByText('+5 silver · Earned')).toBeInTheDocument();
  });

  it('history and this week use exact figures, not the Bank\'s rounded wording', async () => {
    api.kid.mockResolvedValue({ ok: true, value: { ...KID,
      history: [{ id: 't2', at: '2026-11-28T10:00:00Z', text: '+262 gold · Earned', type: 'payout', amounts: { gold: 262.2 } }],
      statement: { rows: { earned: { gold: 262.2, silver: 54 }, spent: {} }, lines: ['Earned: 54 silver, 262 gold'] },
    } });
    kidPage();
    const history = await screen.findByLabelText('History');
    expect(history).toHaveTextContent('+262.20');
    expect(history).toHaveTextContent('· Earned');
    expect(history).not.toHaveTextContent('+262 gold');
    const week = screen.getByLabelText('This week');
    expect(week).toHaveTextContent('Earned');
    expect(week).toHaveTextContent('262.20');
    expect(week).not.toHaveTextContent('Spent');
  });

  it('adjusts: plan, preview, apply, and a second confirm over the threshold', async () => {
    kidPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Adjust…' }));
    fireEvent.change(await screen.findByLabelText('Amount (− to take away)'), { target: { value: '-2' } });
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'double payout' } });
    api.corrections.plan.mockResolvedValue({ ok: true, value: { id: 'b1', kind: 'adjust', reason: 'double payout', people: [{ person: 'kid-one', lines: [{ person: 'kid-one', currency: 'gold', delta: -2, tranche: 'earned' }] }] } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await waitFor(() => expect(api.corrections.plan).toHaveBeenCalledWith({ kind: 'adjust', person: 'kid-one', currency: 'gold', delta: -2, tranche: 'earned', reason: 'double payout' }));
    expect(await screen.findByLabelText('Correction preview')).toHaveTextContent('−2.00');

    api.corrections.apply.mockResolvedValueOnce({ ok: false, code: 'NEEDS_CONFIRM', message: 'confirm', details: { over: [{ person: 'kid-one', currency: 'gold', total: -2, limit: 1 }] } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(await screen.findByText('This is a large correction')).toBeInTheDocument();
    expect(api.corrections.apply).toHaveBeenLastCalledWith('b1', false);

    api.corrections.apply.mockResolvedValueOnce({ ok: true, value: { id: 'b1', status: 'applied' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm and apply' }));
    await waitFor(() => expect(api.corrections.apply).toHaveBeenLastCalledWith('b1', true));
    await waitFor(() => expect(notify).toHaveBeenCalledWith(expect.objectContaining({ title: 'Correction applied' })));
    await waitFor(() => expect(api.kid).toHaveBeenCalledTimes(2));
  });

  it('gives free time with a reason', async () => {
    kidPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Free time…' }));
    fireEvent.change(await screen.findByLabelText('Minutes'), { target: { value: '20' } });
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'helped with dinner' } });
    api.waiting.freeGrant.mockResolvedValue({ ok: true, value: {} });
    fireEvent.click(screen.getByRole('button', { name: 'Give time' }));
    await waitFor(() => expect(api.waiting.freeGrant).toHaveBeenCalledWith({ person: 'kid-one', product: 'game-time', units: 20, note: 'helped with dinner' }));
    expect(logged.map(([e]) => e)).toContain('economy.admin.kid.free-time');
  });

  it('gives free time in the metered product the child has, whatever its id', async () => {
    api.kid.mockResolvedValue({ ok: true, value: { ...KID, products: { 'arcade-minutes': { kind: 'metered', label: 'Arcade', available: 10 }, dessert: { kind: 'voucher' } } } });
    kidPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Free time…' }));
    api.waiting.freeGrant.mockResolvedValue({ ok: true, value: {} });
    fireEvent.click(await screen.findByRole('button', { name: 'Give time' }));
    await waitFor(() => expect(api.waiting.freeGrant).toHaveBeenCalledWith(expect.objectContaining({ product: 'arcade-minutes', units: 15 })));
  });

  it('disables free time while the market is off, and says why', async () => {
    api.kid.mockResolvedValue({ ok: true, value: { ...KID, mode: 'off' } });
    kidPage();
    expect(await screen.findByRole('button', { name: 'Free time…' })).toBeDisabled();
    expect(screen.getByText('Free time: The market is off, so no time can be given.')).toBeInTheDocument();
  });
});

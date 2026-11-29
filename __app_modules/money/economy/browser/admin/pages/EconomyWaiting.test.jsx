import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, cleanup, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({
  overview: vi.fn(),
  waiting: { decide: vi.fn(), redeem: vi.fn(), cashIn: vi.fn(), familyTime: vi.fn(), switches: vi.fn() },
}));
vi.mock('../economyAdminApi.js', () => ({ economyAdminApi: api }));
vi.mock('@/lib/logging/Logger.js', () => ({ default: () => ({ child: () => ({ info() {}, debug() {}, warn() {}, error() {} }) }) }));
const notify = vi.hoisted(() => vi.fn());
vi.mock('@mantine/notifications', () => ({ notifications: { show: notify } }));

import EconomyWaiting from './EconomyWaiting.jsx';
import { renderPage } from '../testHarness.jsx';

const OVERVIEW = {
  // kid-two has no coins yet: on the roster, not in `kids`.
  kids: [{ person: 'kid-one', name: 'Kid One', exact: {} }],
  roster: [{ person: 'kid-one', name: 'Kid One' }, { person: 'kid-two', name: 'Kid Two' }],
  approvals: [{ id: 'a1', kind: 'transfer', from: 'kid-one', to: 'kid-two', currency: 'silver', amount: 30, note: 'for the game', createdAt: '2026-11-28T10:00:00Z' }],
  openCertificates: [{ id: 'c1', owner: 'kid-one', amount: { usd: 4, coins: 16, currency: 'gold' }, expiresAt: '2027-01-20T00:00:00Z' }],
  openGrants: [{ id: 'g1', device: 'garage-pc' }],
  switches: { spending_paused: false },
};

beforeEach(() => {
  cleanup(); notify.mockReset();
  api.overview.mockReset(); Object.values(api.waiting).forEach((f) => f.mockReset());
  api.overview.mockResolvedValue({ ok: true, value: OVERVIEW });
});

describe('EconomyWaiting', () => {
  it('approves and declines', async () => {
    renderPage(<EconomyWaiting />);
    expect(await screen.findByText(/to Kid Two · for the game/)).toBeInTheDocument();
    api.waiting.decide.mockResolvedValueOnce({ ok: false, code: 'NO_APPROVAL', message: 'That approval is gone.' });
    fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
    await waitFor(() => expect(api.waiting.decide).toHaveBeenCalledWith('a1', false, null));
    await waitFor(() => expect(notify).toHaveBeenCalledWith(expect.objectContaining({ color: 'red', message: 'That approval is gone.' })));
    api.waiting.decide.mockResolvedValueOnce({ ok: true, value: { state: 'approved' } });
    // an optional note goes with the decision
    fireEvent.change(screen.getByLabelText('Note for Kid One'), { target: { value: 'ok, it is a birthday' } });
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(api.waiting.decide).toHaveBeenLastCalledWith('a1', true, 'ok, it is a birthday'));
    await waitFor(() => expect(api.overview).toHaveBeenCalledTimes(2));
  });

  it('pays out a certificate after the grown-up confirms the handover', async () => {
    renderPage(<EconomyWaiting />);
    fireEvent.click(await screen.findByRole('button', { name: 'Paid out' }));
    expect(screen.getByText('Hand Kid One $4.00, then confirm.')).toBeInTheDocument();
    expect(api.waiting.redeem).not.toHaveBeenCalled();
    api.waiting.redeem.mockResolvedValue({ ok: true, value: { state: 'redeemed' } });
    fireEvent.click(screen.getByRole('button', { name: 'I handed it over' }));
    await waitFor(() => expect(api.waiting.redeem).toHaveBeenCalledWith('dsx:certificate:c1'));
  });

  it('records cash for any roster child (even one with no coins) and says the child must confirm at the reader', async () => {
    renderPage(<EconomyWaiting />);
    const select = await screen.findByRole('textbox', { name: 'Child' });
    fireEvent.click(select);
    fireEvent.click(await screen.findByRole('option', { name: 'Kid Two' }));
    fireEvent.change(screen.getByLabelText('Dollars'), { target: { value: '5' } });
    api.waiting.cashIn.mockResolvedValue({ ok: true, value: { id: 'i1', state: 'open' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record cash' }));
    await waitFor(() => expect(api.waiting.cashIn).toHaveBeenCalledWith('kid-two', 5));
    expect(await screen.findByText('Kid Two must touch the reader at the garage to take the coins.')).toBeInTheDocument();
  });

  it('before the ledger switch Record cash is not offered', async () => {
    api.overview.mockResolvedValue({ ok: true, value: { ...OVERVIEW, ledgerStore: 'per-user' } });
    renderPage(<EconomyWaiting />);
    const select = await screen.findByRole('textbox', { name: 'Child' });
    fireEvent.click(select);
    fireEvent.click(await screen.findByRole('option', { name: 'Kid Two' }));
    fireEvent.change(screen.getByLabelText('Dollars'), { target: { value: '5' } });
    const button = screen.getByRole('button', { name: 'Record cash' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', 'Cash-in waits for the ledger switch');
  });

  it('starts family time on a device and pauses spending', async () => {
    renderPage(<EconomyWaiting />);
    fireEvent.change(await screen.findByRole('textbox', { name: 'Device' }), { target: { value: 'living-room' } });
    api.waiting.familyTime.mockResolvedValue({ ok: true, value: {} });
    fireEvent.click(screen.getByRole('button', { name: 'Start family time' }));
    await waitFor(() => expect(api.waiting.familyTime).toHaveBeenCalledWith('living-room'));
    api.waiting.switches.mockResolvedValue({ ok: true, value: { spending_paused: true } });
    fireEvent.click(screen.getByLabelText('Spending paused'));
    await waitFor(() => expect(api.waiting.switches).toHaveBeenCalledWith({ spending_paused: true }));
  });
});

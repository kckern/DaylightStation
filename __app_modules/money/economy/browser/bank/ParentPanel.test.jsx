import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';

const api = vi.hoisted(() => ({
  bank: vi.fn(), openIntent: vi.fn(), intent: vi.fn(), cancelIntent: vi.fn(), waitForIntent: vi.fn(),
  overview: vi.fn(), decide: vi.fn(), cashIn: vi.fn(), redeem: vi.fn(), freeGrant: vi.fn(), switches: vi.fn(), familyTime: vi.fn(),
}));
vi.mock('../market/marketApi.js', () => ({
  marketApi: {
    bank: api.bank, openIntent: api.openIntent, intent: api.intent, cancelIntent: api.cancelIntent,
    parent: { overview: api.overview, decide: api.decide, cashIn: api.cashIn, redeem: api.redeem, freeGrant: api.freeGrant, switches: api.switches, familyTime: api.familyTime },
  },
  waitForIntent: api.waitForIntent,
}));

const fingers = vi.hoisted(() => ({}));
const ident = vi.hoisted(() => ({ registerIdentify: vi.fn(), clearUnlock: vi.fn(), unlockState: 'scanning' }));
vi.mock('./identityContext.js', () => ({
  useBankIdentity: () => ident,
  BankIdentityProvider: ({ children }) => children,
  BankIdentityContext: {},
}));

import BankApp from './BankApp.jsx';

const OVERVIEW = {
  mode: 'live', valid: false, errors: ['offers.gt-15: price source missing'], defaultsUsed: ['a', 'b', 'c'],
  kids: [{ person: 'kid1', name: 'Kid One', exact: { silver: 3 } }],
  approvals: [
    { id: 'a1', kind: 'transfer', from: 'kid1', to: 'kid2', currency: 'silver', amount: 30, note: 'for the game', createdAt: '2026-11-28T10:00:00Z' },
    { id: 'a2', kind: 'cash-out', person: 'kid1', currency: 'gold', amount: 10, usd: 2.5, createdAt: '2026-11-28T11:00:00Z' },
  ],
  reserveUsd: 12.5,
  openCertificates: [{ id: 'c1', owner: 'kid1', amount: { usd: 4, coins: 16 }, expiresAt: '2027-01-20T00:00:00Z' }],
  promisedInterest: {}, openGrants: [], switches: { spending_paused: false }, recent: [],
};

let waits;
beforeEach(() => {
  Object.values(api).forEach((f) => f.mockReset());
  ident.registerIdentify.mockReset(); ident.clearUnlock.mockReset();
  ident.registerIdentify.mockImplementation((lock) => new Promise((res) => { fingers[lock] = res; }));
  api.openIntent.mockImplementation(async (body) => ({
    ok: true,
    value: { id: body.owner === '*' ? 'door' : `${body.action}-1`, state: 'open', parties: [body.owner], confirmed: [], expiresAt: '2099-01-01T00:00:00Z' },
  }));
  waits = {};
  api.waitForIntent.mockImplementation((id) => new Promise((res) => { waits[id] = res; }));
  api.overview.mockResolvedValue({ ok: true, value: OVERVIEW });
  api.decide.mockResolvedValue({ ok: true, value: { id: 'a1', state: 'approved' } });
  api.switches.mockResolvedValue({ ok: true, value: {} });
});

async function openPanel(props = {}) {
  render(<BankApp config={{ people: [{ id: 'kid1', name: 'Kid One' }, { id: 'kid2', name: 'Kid Two' }], ...props.config }} deviceId={props.deviceId} />);
  fireEvent.click(screen.getByRole('button', { name: 'Grown-up' }));
  expect(screen.getByText('Grown-up, put your finger on the scanner')).toBeInTheDocument();
  await waitFor(() => expect(ident.registerIdentify).toHaveBeenCalledWith('bank-parent'));
  await act(async () => { fingers['bank-parent']({ matched: true, userId: 'mom' }); });
  await waitFor(() => expect(api.openIntent).toHaveBeenCalledWith({ owner: 'mom', action: 'identify' }));
  expect(await screen.findByText("Touch again to confirm you're a grown-up")).toBeInTheDocument();
  // The second touch is held as host unlock context, not the emergency gesture.
  expect(ident.registerIdentify).toHaveBeenCalledWith('bank-parent-confirm');
  await act(async () => { waits['identify-1']({ state: 'done', intent: { id: 'identify-1', state: 'done', result: { person: 'mom' } } }); });
  await screen.findByTestId('parent-panel');
  expect(api.overview).toHaveBeenCalledWith('identify-1');
}

describe('Grown-up panel', () => {
  it('two touches open the overview: approvals, reserve, certificates and config status', async () => {
    await openPanel();
    expect(screen.getByTestId('approval-a1')).toHaveTextContent('Kid One wants to give Kid Two 30 silver');
    expect(screen.getByTestId('approval-a1')).toHaveTextContent('for the game');
    expect(screen.getByTestId('approval-a2')).toHaveTextContent('Kid One wants to cash out 10 gold ($2.50)');
    expect(screen.getByText('Cash in the reserve: $12.50')).toBeInTheDocument();
    expect(screen.getByText(/Kid One: \$4\.00/)).toBeInTheDocument();
    expect(screen.getByText(/Config has errors · 3 settings on defaults/)).toBeInTheDocument();
    expect(screen.getByText('offers.gt-15: price source missing')).toBeInTheDocument();
  });

  it('approve and decline carry the parent intent, then reload', async () => {
    await openPanel();
    fireEvent.click(screen.getAllByRole('button', { name: 'Approve' })[0]);
    await waitFor(() => expect(api.decide).toHaveBeenCalledWith('a1', true, 'identify-1'));
    await waitFor(() => expect(api.overview).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getAllByRole('button', { name: 'Decline' })[1]);
    await waitFor(() => expect(api.decide).toHaveBeenCalledWith('a2', false, 'identify-1'));
  });

  it('says only a grown-up can open it when the server says NOT_PARENT', async () => {
    api.overview.mockResolvedValue({ ok: false, status: 403, code: 'NOT_PARENT', message: 'not a parent' });
    render(<BankApp />);
    fireEvent.click(screen.getByRole('button', { name: 'Grown-up' }));
    await waitFor(() => expect(ident.registerIdentify).toHaveBeenCalledWith('bank-parent'));
    await act(async () => { fingers['bank-parent']({ matched: true, userId: 'kid1' }); });
    await waitFor(() => expect(waits['identify-1']).toBeTypeOf('function'));
    await act(async () => { waits['identify-1']({ state: 'done', intent: { id: 'identify-1', state: 'done' } }); });
    expect(await screen.findByTestId('parent-refused')).toHaveTextContent('Only a grown-up can open this.');
  });

  it('marks a certificate paid after the cash is handed over', async () => {
    api.redeem.mockResolvedValueOnce({ ok: false, code: 'ALREADY_REDEEMED', message: 'Already paid out.' });
    await openPanel();
    const row = screen.getByTestId('certificate-c1');
    fireEvent.click(row.querySelector('button'));
    expect(row).toHaveTextContent('Hand Kid One $4.00, then press Paid out');
    fireEvent.click(screen.getByRole('group', { name: 'Pay Kid One' }).querySelectorAll('button')[1]);
    await waitFor(() => expect(api.redeem).toHaveBeenCalledWith('dsx:certificate:c1', 'identify-1'));
    expect(await screen.findByText('Already paid out.')).toBeInTheDocument();
    api.redeem.mockResolvedValueOnce({ ok: true, value: { state: 'redeemed' } });
    fireEvent.click(row.querySelector('button'));
    fireEvent.click(screen.getByRole('group', { name: 'Pay Kid One' }).querySelectorAll('button')[1]);
    await waitFor(() => expect(api.overview).toHaveBeenCalledTimes(2));
  });

  it('pauses spending', async () => {
    await openPanel();
    fireEvent.click(screen.getByRole('switch', { name: /Spending is on/ }));
    await waitFor(() => expect(api.switches).toHaveBeenCalledWith({ parentIntentId: 'identify-1', spending_paused: true }));
  });

  it('records cash, then waits for the child to take the coins', async () => {
    api.cashIn.mockResolvedValue({ ok: true, value: { id: 'ci1', state: 'open', parties: ['kid1'] } });
    await openPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Dollars plus' }));
    fireEvent.click(screen.getByRole('button', { name: 'Record $6.00 cash' }));
    await waitFor(() => expect(api.cashIn).toHaveBeenCalledWith('kid1', 6, 'identify-1'));
    expect(await screen.findByTestId('cash-in-waiting')).toHaveTextContent('Kid One, touch the reader to take your coins');
    await act(async () => { waits.ci1({ state: 'done', intent: { id: 'ci1', state: 'done' } }); });
    expect(await screen.findByText('Kid One got the coins for $6.00.')).toBeInTheDocument();
  });

  it('gives free time with a preset reason', async () => {
    api.freeGrant.mockResolvedValue({ ok: true, value: {} });
    await openPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Free minutes plus' }));
    fireEvent.click(screen.getByRole('button', { name: 'Give 20 minutes' }));
    await waitFor(() => expect(api.freeGrant).toHaveBeenCalledWith({ parentIntentId: 'identify-1', person: 'kid1', product: 'game-time', units: 20, note: 'Helped out' }));
    expect(await screen.findByText('Kid One got 20 free minutes.')).toBeInTheDocument();
  });

  it('opens family time on a picked screen', async () => {
    api.familyTime.mockResolvedValue({ ok: true, value: { grant: { id: 'g1' } } });
    await openPanel({ config: { screens: [{ id: 'livingroom-tv', label: 'Living room' }] } });
    fireEvent.click(screen.getByRole('button', { name: 'Start family time' }));
    await waitFor(() => expect(api.familyTime).toHaveBeenCalledWith({ parentIntentId: 'identify-1', product: 'game-time', device: 'livingroom-tv', consumer: 'arcade' }));
    expect(await screen.findByText('Family time is open on Living room.')).toBeInTheDocument();
  });

  it('closes on Done and after the idle time', async () => {
    render(<BankApp config={{ parentIdleMs: 80 }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Grown-up' }));
    expect(screen.getByText('Grown-up, put your finger on the scanner')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('Your bank: put your finger on the scanner')).toBeInTheDocument(), { timeout: 1000 });
    fireEvent.click(screen.getByRole('button', { name: 'Grown-up' }));
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.getByText('Your bank: put your finger on the scanner')).toBeInTheDocument();
  });
});

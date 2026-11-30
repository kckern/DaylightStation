import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';

// --- market API: every call the bank makes, controlled per test ---
const api = vi.hoisted(() => ({
  bank: vi.fn(),
  openIntent: vi.fn(),
  intent: vi.fn(),
  cancelIntent: vi.fn(),
  previewTransfer: vi.fn(),
  previewDeposit: vi.fn(),
  cashOutQuote: vi.fn(),
  waitForIntent: vi.fn(),
  printStatement: vi.fn(),
}));
vi.mock('../market/marketApi.js', () => ({
  marketApi: {
    bank: api.bank, openIntent: api.openIntent, intent: api.intent, cancelIntent: api.cancelIntent,
    previewTransfer: api.previewTransfer, previewDeposit: api.previewDeposit, cashOutQuote: api.cashOutQuote,
    printStatement: api.printStatement,
  },
  waitForIntent: api.waitForIntent,
}));

// --- identity: the Door's finger is resolved by the test ---
const identity = vi.hoisted(() => ({ door: null }));
const ident = vi.hoisted(() => ({
  registerIdentify: vi.fn(),
  clearUnlock: vi.fn(),
  unlockState: 'scanning',
}));
vi.mock('./identityContext.js', () => ({
  useBankIdentity: () => ident,
  BankIdentityProvider: ({ children }) => children,
  BankIdentityContext: {},
}));

import BankApp from './BankApp.jsx';
import { manifest } from './index.jsx';

function makeBank(over = {}) {
  return {
    person: 'kid1', name: 'Kid One', mode: 'live', configValid: true,
    currencies: { silver: { name: 'Silver' }, gold: { name: 'Gold' }, gems: { name: 'Gems' } },
    balances: { silver: 54, gold: 262.7, gems: 74 },
    products: { 'game-time': { kind: 'metered', label: 'Game time', available: 25 } },
    catalogue: [
      { offer: 'gt-15', product: 'game-time', kind: 'metered', label: 'Game time', units: { minutes: 15 },
        quotes: [{ currency: 'silver', amount: 20 }, { currency: 'gold', amount: 1.95 }], unavailable: [],
        outcome: 'allow', message: null, affordable: { silver: true, gold: true } },
      { offer: 'gt-60', product: 'game-time', kind: 'metered', label: 'Game time', units: { minutes: 60 },
        quotes: [{ currency: 'silver', amount: 80 }], unavailable: [],
        outcome: 'refuse', message: 'That is more than a day allows.', affordable: { silver: false } },
    ],
    grants: [], pools: [], deposits: [], depositOffers: [], positions: [], assets: [], instruments: [],
    features: { transfers: false, pools: false, cashOut: false, cashIn: false, investing: false, savings: false },
    approvalsWaiting: [],
    history: [{ id: 'h1', at: '2026-11-27T10:00:00Z', text: '+5 gold · Sunday' }],
    ...over,
  };
}

let finishWait;
beforeEach(() => {
  Object.values(api).forEach((f) => f.mockReset());
  ident.registerIdentify.mockReset(); ident.clearUnlock.mockReset();
  ident.unlockState = 'scanning';
  ident.registerIdentify.mockImplementation((lock) => (lock === 'bank-open'
    ? new Promise((res) => { identity.door = res; })
    : new Promise(() => {})));
  api.bank.mockResolvedValue({ ok: true, value: makeBank() });
  api.openIntent.mockResolvedValue({ ok: true, value: { id: 'i1', state: 'open', parties: ['kid1'], confirmed: [], expiresAt: '2099-01-01T00:00:00Z' } });
  api.waitForIntent.mockImplementation(() => new Promise((res) => { finishWait = res; }));
});

async function openByFinger(props = {}) {
  render(<BankApp {...props} />);
  expect(screen.getByText('Touch the reader to open your bank')).toBeInTheDocument();
  await waitFor(() => expect(ident.registerIdentify).toHaveBeenCalledWith('bank-open'));
  await act(async () => { identity.door({ matched: true, userId: 'kid1' }); });
  await screen.findByText(/Kid One/);
}

describe('Bank manifest', () => {
  it('is not a game, so the Sunday game gate does not wrap it', () => {
    expect(manifest.id).toBe('bank');
    expect(manifest.category).not.toBe('games');
  });
});

describe('BankApp door and home', () => {
  it('shows this week in plain words and prints it on request', async () => {
    api.bank.mockResolvedValue({ ok: true, value: { ...makeBank(), statement: { since: '2026-11-22T00:00:00Z', lines: ['Earned: 30 silver', 'Spent: 10 silver'] } } });
    api.printStatement.mockResolvedValue({ ok: true, value: { printed: true } });
    await openByFinger();
    expect(screen.getByText(/Earned: 30 silver/)).toBeInTheDocument();
    fireEvent.click(screen.getByText('Print my week'));
    await screen.findByText('Your week is printing.');
    expect(api.printStatement).toHaveBeenCalledWith('kid1');
  });

  it('this week shows earnings as coin tiles and still says what was spent', async () => {
    api.bank.mockResolvedValue({ ok: true, value: { ...makeBank(), statement: { since: '2026-11-22T00:00:00Z', rows: { earned: { silver: 30 } }, lines: ['Earned: 30 silver', 'Spent: 10 silver'] } } });
    await openByFinger();
    expect(screen.getByText(/This week you earned/)).toBeInTheDocument();
    expect(screen.getByText('Spent: 10 silver')).toBeInTheDocument();
  });

  it('opens the bank of whoever touches the reader, with whole-coin balances', async () => {
    await openByFinger();
    expect(api.bank).toHaveBeenCalledWith('kid1');
    expect(screen.getByTestId('balance-silver')).toHaveTextContent('54');
    expect(screen.getByTestId('balance-gold')).toHaveTextContent('262');
    expect(screen.getByTestId('balance-gold')).not.toHaveTextContent('262.7');
    expect(screen.getByTestId('balance-gems')).toHaveTextContent('74');
    expect(screen.getByTestId('time-game-time')).toHaveTextContent(/Game time left\s*25 minutes/);
    expect(screen.getByText('+5 gold · Sunday')).toBeInTheDocument();
    expect(ident.clearUnlock).toHaveBeenCalled();
  });

  it('opens a bank by tapping a face from config.people, using the real photo', async () => {
    render(<BankApp config={{ people: [{ id: 'kid2', name: 'Kid Two' }] }} />);
    const img = screen.getByAltText('Kid Two');
    expect(img.getAttribute('src')).toContain('static/img/users/kid2');
    fireEvent.click(screen.getByRole('button', { name: "Open Kid Two's bank" }));
    await waitFor(() => expect(api.bank).toHaveBeenCalledWith('kid2'));
  });

  it('says so when the finger is unknown', () => {
    ident.unlockState = 'denied';
    render(<BankApp />);
    expect(screen.getByText(/does not know that finger/)).toBeInTheDocument();
  });

  it('shows only the tabs whose features are on', async () => {
    api.bank.mockResolvedValue({ ok: true, value: makeBank({ features: { transfers: true, pools: false, savings: true } }) });
    await openByFinger();
    expect(screen.getByRole('button', { name: 'Give' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pools' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Invest' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cash out' })).toBeNull();
  });

  it('returns to the Door after the idle time', async () => {
    await openByFinger({ config: { idleMs: 60 } });
    await waitFor(() => expect(screen.getByText('Touch the reader to open your bank')).toBeInTheDocument(), { timeout: 1000 });
    expect(screen.queryByTestId('balance-silver')).toBeNull();
  });

  it('Done closes the bank', async () => {
    await openByFinger();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.getByText('Touch the reader to open your bank')).toBeInTheDocument();
  });
});

describe('BankApp buying', () => {
  it('prices round up, a refused package shows its reason, and a buy waits for the finger', async () => {
    await openByFinger();
    fireEvent.click(screen.getByRole('button', { name: 'Buy game time' }));
    const card = screen.getByTestId('offer-gt-15');
    expect(card).toHaveTextContent('15 minutes');
    const goldBtn = screen.getByRole('button', { name: 'Buy with 2 Gold' });
    const off = screen.getByTestId('offer-gt-60');
    expect(off).toHaveTextContent('That is more than a day allows.');
    expect(screen.getByRole('button', { name: 'Buy with 80 Silver' })).toBeDisabled();

    fireEvent.click(goldBtn);
    expect(screen.getByRole('dialog', { name: 'Buy 15 minutes?' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Yes, buy it' }));
    await waitFor(() => expect(api.openIntent).toHaveBeenCalledWith({ owner: 'kid1', action: 'purchase', offer: 'gt-15', currency: 'gold' }));
    expect(await screen.findByTestId('bank-waiting')).toHaveTextContent('touch the reader to confirm');
    // The confirm holds an identify lock so an admin finger is not read as the emergency gesture.
    expect(ident.registerIdentify).toHaveBeenCalledWith('bank-confirm');

    await act(async () => { finishWait({ state: 'done', intent: { id: 'i1', state: 'done', result: { entitlement: { id: 'e1' } } } }); });
    expect(await screen.findByTestId('bank-done')).toHaveTextContent('You bought 15 minutes.');
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    await waitFor(() => expect(api.bank).toHaveBeenCalledTimes(2));
  });

  it("shows the server's words when the intent is refused", async () => {
    api.openIntent.mockResolvedValue({ ok: false, code: 'UNAFFORDABLE', message: 'You need 3 more gold.' });
    await openByFinger();
    fireEvent.click(screen.getByRole('button', { name: 'Buy game time' }));
    fireEvent.click(screen.getByRole('button', { name: 'Buy with 20 Silver' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, buy it' }));
    expect(await screen.findByTestId('bank-failed')).toHaveTextContent('You need 3 more gold.');
  });

  it('shows a failed intent message', async () => {
    await openByFinger();
    fireEvent.click(screen.getByRole('button', { name: 'Buy game time' }));
    fireEvent.click(screen.getByRole('button', { name: 'Buy with 20 Silver' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, buy it' }));
    await screen.findByTestId('bank-waiting');
    await act(async () => { finishWait({ state: 'failed', intent: { id: 'i1', state: 'failed', error: { code: 'POLICY_REFUSED', message: 'No games after bedtime.' } } }); });
    expect(await screen.findByTestId('bank-failed')).toHaveTextContent('No games after bedtime.');
  });
});

describe('BankApp home, deslopified (2026-11-29)', () => {
  it('offers "Play on another screen" only when a screen is set up — never a dead end', async () => {
    await openByFinger();
    expect(screen.queryByRole('button', { name: 'Play on another screen' })).toBeNull();
  });

  it('shows what a history line was for in words, beside its amount', async () => {
    api.bank.mockResolvedValue({ ok: true, value: { ...makeBank(), history: [{ id: 'h9', at: '2026-11-29T10:00:00Z', text: '+1 gems · Piece polished near full speed', what: 'Piece polished near full speed', amounts: { gems: 1 } }] } });
    await openByFinger();
    expect(screen.getByText('Piece polished near full speed')).toBeInTheDocument();
    expect(screen.queryByText(/payout:/)).toBeNull();
  });
});

describe('BankApp other actions', () => {
  it('remote start shows the code and when the time starts counting', async () => {
    api.openIntent.mockResolvedValue({ ok: true, value: { id: 'i2', state: 'open', parties: ['kid1'], confirmed: [], expiresAt: '2099-01-01T00:00:00Z' } });
    await openByFinger({ config: { screens: [{ id: 'livingroom-tv', label: 'Living room' }, { id: 'garage' }] }, deviceId: 'garage' });
    fireEvent.click(screen.getByRole('button', { name: 'Play on another screen' }));
    expect(screen.queryByRole('radio', { name: 'garage' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Get it ready' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, get it ready' }));
    await waitFor(() => expect(api.openIntent).toHaveBeenCalledWith({ owner: 'kid1', action: 'remote-start', details: { product: 'game-time', device: 'livingroom-tv' } }));
    await screen.findByTestId('bank-waiting');
    await act(async () => { finishWait({ state: 'done', intent: { state: 'done', result: { code: '4821', device: 'livingroom-tv' } } }); });
    const done = await screen.findByTestId('bank-done');
    expect(done).toHaveTextContent('4821');
    expect(done).toHaveTextContent('starts counting when the game opens on that screen');
  });

  it('Give offers only the currencies the household lets a child give', async () => {
    api.bank.mockResolvedValue({ ok: true, value: makeBank({ features: { transfers: true, transferCurrencies: ['silver', 'gold'] } }) });
    api.previewTransfer.mockResolvedValue({ ok: true, value: { outcome: 'allow', message: 'ok' } });
    await openByFinger({ config: { people: [{ id: 'kid1', name: 'Kid One' }, { id: 'kid2', name: 'Kid Two' }] } });
    fireEvent.click(screen.getByRole('button', { name: 'Give' }));
    expect(await screen.findByRole('radio', { name: 'silver coins' })).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: 'gems' })).toBeNull();
  });

  it('a gift needs two fingers and says whose turn it is', async () => {
    api.bank.mockResolvedValue({ ok: true, value: makeBank({ features: { transfers: true } }) });
    api.previewTransfer.mockResolvedValue({ ok: true, value: { outcome: 'allow', message: 'Kid Two gets 1 silver.' } });
    api.openIntent.mockResolvedValue({ ok: true, value: { id: 'i3', state: 'open', parties: ['kid1', 'kid2'], confirmed: [], expiresAt: '2099-01-01T00:00:00Z' } });
    let update;
    api.waitForIntent.mockImplementation((id, { onUpdate }) => { update = onUpdate; return new Promise((res) => { finishWait = res; }); });
    await openByFinger({ config: { people: [{ id: 'kid1', name: 'Kid One' }, { id: 'kid2', name: 'Kid Two' }] } });
    fireEvent.click(screen.getByRole('button', { name: 'Give' }));
    expect(await screen.findByText('Kid Two gets 1 silver.')).toBeInTheDocument();
    expect(api.previewTransfer).toHaveBeenCalledWith({ from: 'kid1', to: 'kid2', currency: 'silver', amount: 1 });
    fireEvent.click(screen.getByRole('button', { name: 'Amount plus' }));
    fireEvent.click(screen.getByRole('button', { name: 'Give 2 silver coins to Kid Two' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, give it' }));
    await waitFor(() => expect(api.openIntent).toHaveBeenCalledWith({ owner: 'kid1', action: 'transfer', details: { to: 'kid2', currency: 'silver', amount: 2 } }));
    expect(await screen.findByTestId('bank-waiting')).toHaveTextContent('Kid One, touch the reader to confirm');
    await act(async () => { update({ id: 'i3', state: 'open', parties: ['kid1', 'kid2'], confirmed: ['kid1'] }); });
    expect(screen.getByTestId('bank-waiting')).toHaveTextContent('Now Kid Two, touch the reader');
  });

  it('a refused gift preview blocks the Give button', async () => {
    api.bank.mockResolvedValue({ ok: true, value: makeBank({ features: { transfers: true } }) });
    api.previewTransfer.mockResolvedValue({ ok: true, value: { outcome: 'refuse', message: 'Gifts are capped at 20 a week.' } });
    await openByFinger({ config: { people: ['kid1', 'kid2'] } });
    fireEvent.click(screen.getByRole('button', { name: 'Give' }));
    expect(await screen.findByText('Gifts are capped at 20 a week.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Give \d+ silver coins? to / })).toBeDisabled();
  });

  it('cash out previews dollars and prints on confirm', async () => {
    api.bank.mockResolvedValue({ ok: true, value: makeBank({ features: { cashOut: true } }) });
    api.cashOutQuote.mockImplementation(async (p, coins) => ({ ok: true, value: { currency: 'gold', coins, usd: coins * 0.25, eligible: 40.6 } }));
    await openByFinger();
    fireEvent.click(screen.getByRole('button', { name: 'Cash out' }));
    expect(await screen.findByText('That is $0.25.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Coins to cash out plus' }));
    expect(await screen.findByText('That is $0.50.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Cash out \d+ gold coins? for \$/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, print it' }));
    await waitFor(() => expect(api.openIntent).toHaveBeenCalledWith({ owner: 'kid1', action: 'cash-out', details: { coins: 2 } }));
  });

  it('save previews the interest and opens a deposit', async () => {
    api.bank.mockResolvedValue({ ok: true, value: makeBank({ features: { savings: true }, depositOffers: [{ id: 'save-4w', label: 'Four weeks', currency: 'gold', term: '4w', min: 5, max: 100 }] }) });
    api.previewDeposit.mockResolvedValue({ ok: true, value: { interestAtMaturity: 1.4, maturesAt: '2026-12-26T12:00:00Z' } });
    await openByFinger();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/you get 5 gold coins back plus 1 gold coin more/)).toBeInTheDocument();
    expect(api.previewDeposit).toHaveBeenCalledWith('kid1', 'save-4w', 5);
    fireEvent.click(screen.getByRole('button', { name: /^Save \d+ gold coins?$/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, save them' }));
    await waitFor(() => expect(api.openIntent).toHaveBeenCalledWith({ owner: 'kid1', action: 'deposit', details: { offerId: 'save-4w', amount: 5 } }));
  });
});

describe('BankApp games in the house', () => {
  const game = (over = {}) => ({
    id: 'g1', device: 'livingroom-tv', host: 'kid2', hostName: 'Kid Two',
    participants: [{ person: 'kid2', name: 'Kid Two', remainingMs: 600000 }], coverAsked: null, ...over,
  });

  it('offers to join a game the child is not in', async () => {
    api.bank.mockResolvedValue({ ok: true, value: makeBank({ openGames: [game()] }) });
    await openByFinger({ config: { screens: [{ id: 'livingroom-tv', label: 'Living room' }] } });
    fireEvent.click(screen.getByRole('button', { name: "Join Kid Two's game on Living room" }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, join' }));
    await waitFor(() => expect(api.openIntent).toHaveBeenCalledWith({ owner: 'kid1', action: 'join', details: { grantId: 'g1', person: 'kid1' } }));
  });

  it('offers to pay for a player in your game who asked for cover', async () => {
    const g = game({
      host: 'kid1', hostName: 'Kid One',
      participants: [{ person: 'kid1', name: 'Kid One', remainingMs: 600000 }, { person: 'kid3', name: 'Kid Three', remainingMs: 0 }],
      coverAsked: ['kid3'],
    });
    api.bank.mockResolvedValue({ ok: true, value: makeBank({ openGames: [g] }) });
    await openByFinger();
    expect(screen.queryByRole('button', { name: /^Join/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: "Pay for Kid Three's time" }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, pay for it' }));
    await waitFor(() => expect(api.openIntent).toHaveBeenCalledWith({ owner: 'kid1', action: 'cover', details: { grantId: 'g1', guest: 'kid3' } }));
  });

  it('shows nothing when the child is in the only game and nobody asked', async () => {
    api.bank.mockResolvedValue({ ok: true, value: makeBank({ openGames: [game({ participants: [{ person: 'kid1', name: 'Kid One' }] })] }) });
    await openByFinger();
    expect(screen.queryByRole('region', { name: 'Games in the house' })).toBeNull();
  });
});

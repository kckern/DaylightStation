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
  expect(screen.getByText('Your bank: put your finger on the scanner')).toBeInTheDocument();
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
    expect(screen.getByLabelText('earned 30 silver coins')).toHaveTextContent('+30');
    expect(screen.getByText('Spent: 10 silver')).toBeInTheDocument();
  });

  it('opens the bank of whoever touches the reader, with whole-coin balances', async () => {
    await openByFinger();
    expect(api.bank).toHaveBeenCalledWith('kid1');
    expect(screen.getByTestId('balance-silver')).toHaveTextContent('54');
    expect(screen.getByTestId('balance-gold')).toHaveTextContent('262');
    expect(screen.getByTestId('balance-gold')).not.toHaveTextContent('262.7');
    expect(screen.getByTestId('balance-gems')).toHaveTextContent('74');
    expect(screen.getByTestId('time-game-time')).toHaveTextContent(/25\s*minutes of game time/);
    // Home shows today; earlier days open on a tap.
    expect(screen.queryByText('+5 gold · Sunday')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Earlier days' }));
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
    expect(screen.getByText(/That finger is not known/)).toBeInTheDocument();
  });

  it('shows only the tabs whose features are on', async () => {
    api.bank.mockResolvedValue({ ok: true, value: makeBank({ features: { transfers: true, pools: false, savings: true } }) });
    await openByFinger();
    expect(screen.getByRole('button', { name: 'Give' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pools' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Invest' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Get dollars' })).toBeNull();
  });

  it('counts down before it returns to the Door after the idle time', async () => {
    await openByFinger({ config: { idleMs: 1500 } });
    // The last seconds are on screen: the bank never closes on a child without warning.
    expect(await screen.findByRole('alert')).toHaveTextContent(/Your bank closes in \d+ second/);
    await waitFor(() => expect(screen.getByText('Your bank: put your finger on the scanner')).toBeInTheDocument(), { timeout: 3000 });
    expect(screen.queryByTestId('balance-silver')).toBeNull();
  });

  it('Done closes the bank', async () => {
    await openByFinger();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.getByText('Your bank: put your finger on the scanner')).toBeInTheDocument();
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
    fireEvent.click(screen.getByRole('button', { name: 'Pay 2 gold coins' }));
    await waitFor(() => expect(api.openIntent).toHaveBeenCalledWith({ owner: 'kid1', action: 'purchase', offer: 'gt-15', currency: 'gold' }));
    expect(await screen.findByTestId('bank-waiting')).toHaveTextContent('put your finger on the scanner');
    // The confirm holds an identify lock so an admin finger is not read as the emergency gesture.
    expect(ident.registerIdentify).toHaveBeenCalledWith('bank-confirm');

    await act(async () => { finishWait({ state: 'done', intent: { id: 'i1', state: 'done', result: { entitlement: { id: 'e1' } } } }); });
    // Success is a ceremony: the title says what happened, and the bank refreshes at once
    // so the header's coins count down under it.
    expect(await screen.findByRole('dialog', { name: '15 minutes more game time!' })).toBeInTheDocument();
    expect(screen.getByTestId('bank-done')).toHaveTextContent('2 gold coins paid.');
    await waitFor(() => expect(api.bank).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('button', { name: 'Back to my bank' }));
    await waitFor(() => expect(api.bank).toHaveBeenCalledTimes(3));
  });

  it("shows the server's words when the intent is refused", async () => {
    api.openIntent.mockResolvedValue({ ok: false, code: 'UNAFFORDABLE', message: 'You need 3 more gold.' });
    await openByFinger();
    fireEvent.click(screen.getByRole('button', { name: 'Buy game time' }));
    fireEvent.click(screen.getByRole('button', { name: 'Buy with 20 Silver' }));
    fireEvent.click(screen.getByRole('button', { name: 'Pay 20 silver coins' }));
    expect(await screen.findByTestId('bank-failed')).toHaveTextContent('You need 3 more gold.');
  });

  it('shows a failed intent message', async () => {
    await openByFinger();
    fireEvent.click(screen.getByRole('button', { name: 'Buy game time' }));
    fireEvent.click(screen.getByRole('button', { name: 'Buy with 20 Silver' }));
    fireEvent.click(screen.getByRole('button', { name: 'Pay 20 silver coins' }));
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
    api.bank.mockResolvedValue({ ok: true, value: { ...makeBank(), history: [{ id: 'h9', at: new Date().toISOString(), text: '+1 gems · Piece polished near full speed', what: 'Piece polished near full speed', amounts: { gems: 1 } }] } });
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
    expect(await screen.findByTestId('bank-waiting')).toHaveTextContent('Kid One, put your finger on the scanner');
    await act(async () => { update({ id: 'i3', state: 'open', parties: ['kid1', 'kid2'], confirmed: ['kid1'] }); });
    expect(screen.getByTestId('bank-waiting')).toHaveTextContent('Now Kid Two, put your finger on the scanner');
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
    fireEvent.click(screen.getByRole('button', { name: 'Get dollars' }));
    const said = () => screen.getAllByRole('status').map((e) => e.textContent).join(' ');
    await waitFor(() => expect(said()).toContain('$0.25'));
    fireEvent.click(screen.getByRole('button', { name: 'Coins to cash out plus' }));
    await waitFor(() => expect(said()).toContain('$0.50'));
    fireEvent.click(screen.getByRole('button', { name: /^Get \$[\d.]+ for \d+ gold coins?$/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, print it' }));
    await waitFor(() => expect(api.openIntent).toHaveBeenCalledWith({ owner: 'kid1', action: 'cash-out', details: { coins: 2 } }));
  });

  it('save previews the interest and opens a deposit', async () => {
    api.bank.mockResolvedValue({ ok: true, value: makeBank({ features: { savings: true }, depositOffers: [{ id: 'save-4w', label: 'Four weeks', currency: 'gold', term: '4w', min: 5, max: 100 }] }) });
    api.previewDeposit.mockResolvedValue({ ok: true, value: { interestAtMaturity: 1.4, maturesAt: '2026-12-26T12:00:00Z' } });
    await openByFinger();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    // The jar's caption shows the extra coin, never a promise of nothing.
    await waitFor(() => expect(screen.getAllByRole('status').map((e) => e.textContent).join(' ')).toMatch(/you get\D*5 back plus\D*1 extra/));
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

describe('BankApp save never offers a nothing extra', () => {
  it('raises the least amount to the first one that earns a whole extra coin', async () => {
    api.bank.mockResolvedValue({ ok: true, value: makeBank({ features: { savings: true }, depositOffers: [{ id: 'save-4w', label: 'Four weeks', currency: 'gold', term: '4w', min: 5, max: 100 }] }) });
    // 1% a week for 4 weeks: 5 coins earn 0.2, so the least that earns one is 25.
    api.previewDeposit.mockImplementation(async (p, o, amount) => ({ ok: true, value: { interestAtMaturity: amount * 0.0406, maturesAt: '2026-12-26T12:00:00Z' } }));
    await openByFinger();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('button', { name: 'Save 25 gold coins' }, { timeout: 3000 })).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByRole('status').map((e) => e.textContent).join(' ')).toMatch(/back plus\D*1 extra/));
  });
});

describe('BankApp v4 round two', () => {
  it('a paused household says so once and opens no form', async () => {
    api.bank.mockResolvedValue({ ok: true, value: makeBank({ paused: true, features: { transfers: true } }) });
    await openByFinger();
    expect(screen.getByRole('button', { name: 'Game time (paused)' })).toBeInTheDocument();
    // A paused tile stays on Home (it shakes) instead of opening a screen that only says so again.
    fireEvent.click(screen.getByRole('button', { name: 'Give (paused)' }));
    expect(screen.getByText('Spending is paused. Ask a grown-up.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Give (paused)' })).toHaveClass('is-shaking');
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Give \d/ })).toBeNull();
  });

  it('the Door points at the scanner below the screen', () => {
    const { container } = render(<BankApp />);
    expect(container.querySelector('.bank-door.is-scanner-below .bank-pic--arrow')).not.toBeNull();
  });

  it('the success sheet shows the game time now', async () => {
    await openByFinger();
    fireEvent.click(screen.getByRole('button', { name: 'Buy game time' }));
    fireEvent.click(screen.getByRole('button', { name: 'Buy with 2 Gold' }));
    fireEvent.click(screen.getByRole('button', { name: 'Pay 2 gold coins' }));
    await screen.findByTestId('bank-waiting');
    await act(async () => { finishWait({ state: 'done', intent: { id: 'i1', state: 'done', result: {} } }); });
    expect(await screen.findByTestId('time-now')).toHaveTextContent(/minutes of game time now/);
  });
});

describe('BankApp round three', () => {
  it('Save shows no stepper and no button until the plan’s first preview is back, and never confirms a nothing extra', async () => {
    api.bank.mockResolvedValue({ ok: true, value: makeBank({ features: { savings: true }, depositOffers: [{ id: 'save-4w', label: 'Four weeks', currency: 'gold', term: '4w', min: 5, max: 100 }] }) });
    let answer;
    api.previewDeposit.mockImplementation((p, o, amount) => new Promise((res) => { answer = () => res({ ok: true, value: { interestAtMaturity: amount * 0.0406, maturesAt: '2026-12-26T12:00:00Z' } }); }));
    await openByFinger();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    // A quick tap finds nothing to press: the plan's rate is not known yet.
    expect(screen.getByText('Working out your extra coins…')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Save \d+ gold/ })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Coins to save' })).toBeNull();
    await waitFor(() => expect(api.previewDeposit).toHaveBeenCalledWith('kid1', 'save-4w', 5));
    await act(async () => { answer(); });
    // The rate is known: the least that earns a coin is 25, and its button waits for 25's own preview.
    const btn = await screen.findByRole('button', { name: 'Save 25 gold coins' });
    expect(btn).toBeDisabled();
    await waitFor(() => expect(api.previewDeposit).toHaveBeenCalledWith('kid1', 'save-4w', 25));
    await act(async () => { answer(); });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save 25 gold coins' })).not.toBeDisabled());
  });

  it('the waiting sheet points at the scanner', async () => {
    await openByFinger({ config: { scannerAt: 'below' } });
    fireEvent.click(screen.getByRole('button', { name: 'Buy game time' }));
    fireEvent.click(screen.getByRole('button', { name: 'Buy with 2 Gold' }));
    fireEvent.click(screen.getByRole('button', { name: 'Pay 2 gold coins' }));
    await screen.findByTestId('bank-waiting');
    expect(document.querySelector('.bank-sheet__arrow.is-below .bank-pic--arrow')).not.toBeNull();
  });

  it('a tap on a shop card buys when exactly one price can be paid, and nudges the prices when there is a choice', async () => {
    await openByFinger();
    fireEvent.click(screen.getByRole('button', { name: 'Buy game time' }));
    expect(screen.getByRole('heading', { name: 'Shop' })).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('offer-gt-15'));
    expect(screen.getByTestId('offer-gt-15')).toHaveClass('is-nudged');
    expect(screen.queryByRole('dialog')).toBeNull();
    // The refused package does nothing on a tap.
    fireEvent.click(screen.getByTestId('offer-gt-60'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a card with one payable price opens its confirm', async () => {
    const b = makeBank();
    b.catalogue[0] = { ...b.catalogue[0], affordable: { silver: false, gold: true } };
    api.bank.mockResolvedValue({ ok: true, value: b });
    await openByFinger();
    fireEvent.click(screen.getByRole('button', { name: 'Buy game time' }));
    fireEvent.click(screen.getByTestId('offer-gt-15'));
    expect(screen.getByRole('dialog', { name: 'Buy 15 minutes?' })).toBeInTheDocument();
  });

  it('the success sheet counts the new game time on the spot, before the bank refreshes', async () => {
    api.bank.mockResolvedValueOnce({ ok: true, value: makeBank() }).mockImplementation(() => new Promise(() => {}));
    await openByFinger();
    fireEvent.click(screen.getByRole('button', { name: 'Buy game time' }));
    fireEvent.click(screen.getByRole('button', { name: 'Buy with 2 Gold' }));
    fireEvent.click(screen.getByRole('button', { name: 'Pay 2 gold coins' }));
    await screen.findByTestId('bank-waiting');
    await act(async () => { finishWait({ state: 'done', intent: { id: 'i1', state: 'done', result: {} } }); });
    expect(await screen.findByTestId('time-now')).toHaveTextContent('25 minutes');
    // 25 before + 15 bought, though the refresh never answers.
    await waitFor(() => expect(screen.getByTestId('time-now')).toHaveTextContent('40 minutes of game time now'), { timeout: 4000 });
  });

  it('a touch on the Door’s drawing makes the arrow to the scanner jump', () => {
    const { container } = render(<BankApp />);
    fireEvent.pointerDown(container.querySelector('.bank-door__pad'));
    expect(container.querySelector('.bank-door__arrow.is-poked')).not.toBeNull();
  });
});

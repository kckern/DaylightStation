import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

// The standalone page (/app/bank) has no fingerprint reader: faces open a
// bank, and it must never tell the garage reader to expect a finger.
const api = vi.hoisted(() => ({
  people: vi.fn(), bank: vi.fn(), openIntent: vi.fn(), cancelIntent: vi.fn(), printStatement: vi.fn(),
}));
vi.mock('../market/marketApi.js', () => ({
  marketApi: { people: api.people, bank: api.bank, openIntent: api.openIntent, cancelIntent: api.cancelIntent, printStatement: api.printStatement },
  waitForIntent: vi.fn(),
}));

import StandaloneBank from './StandaloneBank.jsx';

const ROSTER = [{ id: 'kid1', name: 'Kid One' }, { id: 'kid2', name: 'Kid Two' }];
const bankFor = (person) => ({
  person, name: ROSTER.find((r) => r.id === person)?.name, mode: 'live', configValid: true,
  currencies: { silver: { name: 'Silver' } }, balances: { silver: 12 }, products: {}, catalogue: [],
  features: {}, history: [], statement: null,
});

beforeEach(() => {
  vi.clearAllMocks();
  api.people.mockResolvedValue({ ok: true, value: ROSTER });
  api.bank.mockImplementation(async (person) => ({ ok: true, value: bankFor(person) }));
  api.openIntent.mockResolvedValue({ ok: true, value: { id: 'i1', expiresAt: '2099-01-01T00:00:00Z' } });
});

describe('StandaloneBank (/app/bank)', () => {
  it('shows the household faces and asks for a tap, not the reader', async () => {
    render(<StandaloneBank />);
    expect(await screen.findByText('Tap your face to open your bank')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: "Open Kid Two's bank" })).toBeInTheDocument();
  });

  it('never tells the garage reader to expect a finger', async () => {
    render(<StandaloneBank />);
    await screen.findByText('Tap your face to open your bank');
    expect(api.openIntent).not.toHaveBeenCalled();
  });

  it('a face opens that bank', async () => {
    render(<StandaloneBank />);
    fireEvent.click(await screen.findByRole('button', { name: "Open Kid Two's bank" }));
    expect(await screen.findByText(/Kid Two.s bank/)).toBeInTheDocument();
    expect(api.bank).toHaveBeenCalledWith('kid2');
  });

  it('/app/bank/<id> opens straight into that bank', async () => {
    render(<StandaloneBank person="kid1" />);
    expect(await screen.findByText(/Kid One.s bank/)).toBeInTheDocument();
    expect(await screen.findByTestId('balance-silver')).toHaveTextContent('12');
  });
});

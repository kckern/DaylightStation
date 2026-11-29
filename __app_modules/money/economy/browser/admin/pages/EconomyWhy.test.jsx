import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';

const api = vi.hoisted(() => ({ overview: vi.fn(), why: vi.fn() }));
vi.mock('../economyAdminApi.js', () => ({ economyAdminApi: api }));
vi.mock('@/lib/logging/Logger.js', () => ({ default: () => ({ child: () => ({ info() {}, debug() {}, warn() {}, error() {} }) }) }));
vi.mock('@mantine/notifications', () => ({ notifications: { show: vi.fn() } }));

import EconomyWhy, { instantOf } from './EconomyWhy.jsx';
import { renderPage } from '../testHarness.jsx';

const OFFERS = [
  { offer: 'gt-15', label: 'Game time 15 min', prices: [{ currency: 'gold', amount: 1.25 }, { currency: 'silver', error: 'unknown price source fx' }], outcome: 'allow', message: null, trace: [{ policy: 'school-hours', result: 'allow' }] },
  { offer: 'gt-60', label: 'Game time 60 min', prices: [{ currency: 'gold', amount: 4 }], outcome: 'refuse', message: 'That is the most game time for today.', trace: [{ policy: 'daily-cap', result: 'refuse', why: 'cap-reached', limit: { minutes: 60, per: 'day' }, used: 30, add: 60, remaining: 30 }] },
  { offer: 'treat', label: 'Treat', prices: [{ currency: 'gold', amount: 2 }], outcome: 'parent-approval', message: 'A grown-up has to say yes.', trace: [] },
  { offer: 'peek', label: 'Peek', prices: [{ currency: 'gold', amount: 0.5 }], outcome: 'quote-only', message: 'Prices only right now.', trace: [] },
];

beforeEach(() => {
  cleanup(); api.overview.mockReset(); api.why.mockReset();
  api.overview.mockResolvedValue({ ok: true, value: { kids: [], roster: [{ person: 'kid-one', name: 'Kid One' }] } });
  api.why.mockResolvedValue({ ok: true, value: { person: 'kid-one', at: '2026-11-29T22:00:00Z', calendar: { weekday: 6, minutes: 905, dayType: 'weekend', date: '2026-11-29' }, offers: OFFERS } });
});

describe('EconomyWhy', () => {
  it('asks for one child at the chosen instant and shows each outcome, price and message', async () => {
    renderPage(<EconomyWhy />);
    fireEvent.click(screen.getByRole('textbox', { name: 'Child' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Kid One' }));
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2026-11-29' } });
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: '15:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    await waitFor(() => expect(api.why).toHaveBeenCalledWith({ person: 'kid-one', at: instantOf('2026-11-29', '15:00') }));
    const table = await screen.findByLabelText('Offers');
    // the moment as the server judged it, in household time, with the child's name
    expect(screen.getByLabelText('Judged moment')).toHaveTextContent('Kid One at Saturday 2026-11-29 15:05 · weekend');
    expect(screen.getByText(/Household time/)).toBeInTheDocument();
    const row = (id) => table.querySelector(`[data-offer="${id}"]`);
    expect(row('gt-15')).toHaveTextContent('allow');
    expect(row('gt-15')).toHaveTextContent('1.25');
    expect(row('gt-15')).toHaveTextContent('silver: unknown price source fx');
    expect(row('gt-60')).toHaveTextContent('refuse');
    expect(row('gt-60')).toHaveTextContent('That is the most game time for today.');
    expect(row('treat')).toHaveTextContent('parent-approval');
    expect(row('peek')).toHaveTextContent('quote-only');
  });

  it('expands an offer into its trace with remaining and limit', async () => {
    renderPage(<EconomyWhy />);
    fireEvent.click(screen.getByRole('textbox', { name: 'Child' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Kid One' }));
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    expect(screen.queryByLabelText('Trace')).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Trace for Game time 60 min' }));
    const trace = await screen.findByLabelText('Trace');
    expect(within(trace).getByText('daily-cap')).toBeInTheDocument();
    expect(within(trace).getByText('cap-reached')).toBeInTheDocument();
    expect(trace).toHaveTextContent('30 remaining · limit 60 minutes per day');
  });

  const pick = async () => {
    renderPage(<EconomyWhy />);
    fireEvent.click(screen.getByRole('textbox', { name: 'Child' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Kid One' }));
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
  };

  it('shows a 4xx refusal as the server words it', async () => {
    api.why.mockResolvedValue({ ok: false, status: 400, code: 'BAD_REQUEST', message: 'why needs a person' });
    await pick();
    expect(await screen.findByText('Cannot answer')).toBeInTheDocument();
    expect(screen.getByText('why needs a person')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /retry/i })).toBeNull();
  });

  it('shows a 5xx failure as an error with a retry', async () => {
    api.why.mockResolvedValue({ ok: false, status: 500, code: 'ERROR', message: 'boom' });
    await pick();
    fireEvent.click(await screen.findByRole('button', { name: /retry/i }));
    await waitFor(() => expect(api.why).toHaveBeenCalledTimes(2));
  });
});

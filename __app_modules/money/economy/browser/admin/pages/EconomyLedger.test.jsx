import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';

const api = vi.hoisted(() => ({ ledger: vi.fn(), overview: vi.fn(), corrections: { plan: vi.fn(), apply: vi.fn() } }));
vi.mock('../economyAdminApi.js', () => ({ economyAdminApi: api }));
vi.mock('@/lib/logging/Logger.js', () => ({ default: () => ({ child: () => ({ info() {}, debug() {}, warn() {}, error() {} }) }) }));
const notify = vi.hoisted(() => vi.fn());
vi.mock('@mantine/notifications', () => ({ notifications: { show: notify } }));

import EconomyLedger from './EconomyLedger.jsx';
import { renderPage } from '../testHarness.jsx';

const TXN = {
  id: 't1', at: '2026-11-28T10:00:00Z', type: 'purchase', ref: 'purchase:kid-one:abc',
  lines: [{ account: 'acct:kid-one:wallet:gold', delta: -1.25, tranche: 'earned' }, { account: 'house:sales:gold', delta: 1.25 }],
  links: { offer: 'gt-15' }, authorized_by: { kind: 'fingerprint', person: 'kid-one' }, reading: { finger: 'kid-one' }, note: 'game time',
};

beforeEach(() => {
  cleanup(); notify.mockReset();
  api.ledger.mockReset(); api.overview.mockReset(); api.corrections.plan.mockReset(); api.corrections.apply.mockReset();
  api.overview.mockResolvedValue({ ok: true, value: { kids: [], roster: [{ person: 'kid-one', name: 'Kid One' }, { person: 'kid-two', name: 'Kid Two' }] } });
  api.ledger.mockResolvedValue({ ok: true, value: { items: [TXN], nextCursor: 50, total: 120 } });
});

describe('EconomyLedger', () => {
  it('searches with the filters and pages older', async () => {
    renderPage(<EconomyLedger />);
    expect(await screen.findByText('purchase:kid-one:abc')).toBeInTheDocument();
    expect(api.ledger).toHaveBeenLastCalledWith({ person: null, type: null, ref: null, from: null, to: null, cursor: null, limit: 50 });
    fireEvent.click(screen.getByRole('textbox', { name: 'Person' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Kid One' }));
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'purchase' } });
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-11-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    // the day's start in this browser's timezone, sent as an ISO instant
    const from = new Date('2026-11-01T00:00:00').toISOString();
    await waitFor(() => expect(api.ledger).toHaveBeenLastCalledWith(expect.objectContaining({ person: 'kid-one', type: 'purchase', from, cursor: null })));
    expect(from).toMatch(/Z$/);
    fireEvent.click(screen.getByRole('button', { name: 'Older' }));
    await waitFor(() => expect(api.ledger).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: 50 })));
  });

  it('opens a row from its own button, not a clickable row', async () => {
    renderPage(<EconomyLedger />);
    const open = await screen.findByRole('button', { name: 'Open purchase purchase:kid-one:abc' });
    expect(open.tagName).toBe('BUTTON');
    expect(open.closest('tr')).not.toHaveAttribute('role');
    expect(open.closest('tr')).not.toHaveAttribute('tabindex');
    fireEvent.click(open);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('opens a transaction and shows the server refusal to reverse it as is', async () => {
    renderPage(<EconomyLedger />);
    fireEvent.click(await screen.findByText('purchase:kid-one:abc'));
    const drawer = await screen.findByRole('dialog');
    expect(within(drawer).getByText('Authorized by')).toBeInTheDocument();
    expect(within(drawer).getByText('Reading')).toBeInTheDocument();
    fireEvent.click(within(drawer).getByRole('button', { name: 'Reverse…' }));
    fireEvent.change(within(drawer).getByLabelText('Why reverse it'), { target: { value: 'bought by mistake' } });
    api.corrections.plan.mockResolvedValue({ ok: false, code: 'NOT_REVERSIBLE', message: 'a purchase holds an entitlement; reverse it from the grant instead' });
    fireEvent.click(within(drawer).getByRole('button', { name: 'Preview reversal' }));
    await waitFor(() => expect(api.corrections.plan).toHaveBeenCalledWith({ kind: 'reverse', txnId: 't1', reason: 'bought by mistake' }));
    expect(await within(drawer).findByText('a purchase holds an entitlement; reverse it from the grant instead')).toBeInTheDocument();
  });

  it('previews and applies a reversal, then reloads', async () => {
    renderPage(<EconomyLedger />);
    fireEvent.click(await screen.findByText('purchase:kid-one:abc'));
    const drawer = await screen.findByRole('dialog');
    fireEvent.click(within(drawer).getByRole('button', { name: 'Reverse…' }));
    fireEvent.change(within(drawer).getByLabelText('Why reverse it'), { target: { value: 'oops' } });
    api.corrections.plan.mockResolvedValue({ ok: true, value: { id: 'b2', kind: 'reverse', txnId: 't1', people: [{ person: 'kid-one', lines: [{ person: 'kid-one', currency: 'gold', delta: 1.25, tranche: 'earned' }] }] } });
    fireEvent.click(within(drawer).getByRole('button', { name: 'Preview reversal' }));
    const preview = await within(drawer).findByLabelText('Correction preview');
    expect(preview).toHaveTextContent('+1.25');
    // the roster names the person in the preview
    expect(within(preview).getByText('Kid One')).toBeInTheDocument();
    api.corrections.apply.mockResolvedValue({ ok: true, value: { id: 'b2', status: 'applied' } });
    fireEvent.click(within(drawer).getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(api.corrections.apply).toHaveBeenCalledWith('b2', false));
    await waitFor(() => expect(api.ledger).toHaveBeenCalledTimes(2));
  });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';

const api = vi.hoisted(() => ({ overview: vi.fn(), settings: { get: vi.fn() }, corrections: { plan: vi.fn(), apply: vi.fn(), undo: vi.fn(), list: vi.fn(), get: vi.fn() } }));
vi.mock('../economyAdminApi.js', () => ({ economyAdminApi: api }));
vi.mock('@/lib/logging/Logger.js', () => ({ default: () => ({ child: () => ({ info() {}, debug() {}, warn() {}, error() {} }) }) }));
const notify = vi.hoisted(() => vi.fn());
vi.mock('@mantine/notifications', () => ({ notifications: { show: notify } }));

import { Link } from 'react-router-dom';
import EconomyCorrections from './EconomyCorrections.jsx';
import { renderPage } from '../testHarness.jsx';

const ROSTER = { kids: [], roster: [{ person: 'kid-one', name: 'Kid One' }, { person: 'kid-two', name: 'Kid Two' }] };
const REPRICE = {
  id: 'b1', kind: 'reprice', status: 'planned', reason: 'rate fix', weeks: ['2026-11-23'],
  people: [
    { person: 'kid-one', lines: [{ person: 'kid-one', currency: 'silver', delta: 4, tranche: 'earned', reason: 'reprice', week: '2026-11-23' }], writtenOff: 0 },
    { person: 'kid-two', lines: [{ person: 'kid-two', currency: 'silver', delta: -3, tranche: 'earned', reason: 'reprice', week: '2026-11-23' }, { person: 'kid-two', currency: 'gold', delta: -0.2, tranche: 'earned', reason: 'reprice', week: '2026-11-23' }], writtenOff: 2 },
  ],
};
const APPLIED = { id: 'b0', kind: 'adjust', actor: 'parent-a', createdAt: '2026-11-20T10:00:00Z', status: 'applied', reason: 'birthday', people: [{ person: 'kid-one', lines: [{ currency: 'gold', delta: 5, tranche: 'gift' }], writtenOff: 0 }], postedRefs: ['batch:b0:kid-one:gold'] };
const PLANNED = { id: 'bp', kind: 'adjust', actor: 'parent-a', createdAt: '2026-11-25T10:00:00Z', status: 'planned', reason: 'draft', people: [] };
const OLDER = { id: 'bx', kind: 'backfill', actor: 'parent-a', createdAt: '2026-11-01T10:00:00Z', status: 'undone', reason: 'missed week', people: [] };

beforeEach(() => {
  cleanup(); notify.mockReset();
  for (const f of [api.overview, api.settings.get, ...Object.values(api.corrections)]) f.mockReset();
  api.settings.get.mockResolvedValue({ ok: true, value: { resolved: { config: { currencies: { gold: { precision: 2 }, silver: { precision: 0 }, bronze: { precision: 0 } } } } } });
  api.overview.mockResolvedValue({ ok: true, value: ROSTER });
  api.corrections.list.mockResolvedValue({ ok: true, value: [OLDER, PLANNED, APPLIED] });
});

const AT = '/admin/economy/corrections?kind=reprice&week=2026-11-23&person=kid-two';
const PATH = '/admin/economy/corrections';

describe('EconomyCorrections', () => {
  it('prefills kind, week and child from the query and plans with them', async () => {
    renderPage(<EconomyCorrections />, { path: PATH, at: AT });
    expect(await screen.findByRole('tab', { name: 'Reprice' })).toHaveAttribute('aria-selected', 'true');
    expect(within(screen.getByLabelText('Weeks')).getByText('2026-11-23')).toBeInTheDocument();
    // the child from the query is picked once the roster has loaded
    await waitFor(() => expect(screen.getAllByText('Kid Two').some((el) => el.closest('.mantine-Pill-root'))).toBe(true));
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'rate fix' } });
    api.corrections.plan.mockResolvedValue({ ok: true, value: REPRICE });
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await waitFor(() => expect(api.corrections.plan).toHaveBeenCalledWith({ kind: 'reprice', weeks: ['2026-11-23'], people: ['kid-two'], reason: 'rate fix' }));
  });

  it('before the ledger switch: the banner, and Preview is not offered', async () => {
    api.overview.mockResolvedValue({ ok: true, value: { ...ROSTER, ledgerStore: 'per-user' } });
    renderPage(<EconomyCorrections />, { path: PATH, at: AT });
    expect(await screen.findByTestId('ledger-not-switched')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Preview' })).toBeDisabled());
  });

  it('lists the weeks a reprice did not compare', async () => {
    renderPage(<EconomyCorrections />, { path: PATH, at: AT });
    await screen.findByRole('tab', { name: 'Reprice' });
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'rate fix' } });
    api.corrections.plan.mockResolvedValue({ ok: true, value: { ...REPRICE, notCompared: [{ person: 'kid-two', week: '2026-11-23', reason: 'held', held: 2 }] } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    const note = await screen.findByTestId('not-compared');
    expect(note).toHaveTextContent('2026-11-23: 2 earning lines are still open or unreadable, so nothing is taken back for this week');
  });

  it('previews per-child lines with the week, written-off amounts and totals, then applies', async () => {
    renderPage(<EconomyCorrections />, { path: PATH, at: AT });
    fireEvent.change(await screen.findByLabelText('Reason'), { target: { value: 'rate fix' } });
    api.corrections.plan.mockResolvedValue({ ok: true, value: REPRICE });
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    const preview = await screen.findByLabelText('Correction preview');
    expect(within(preview).getAllByText('2026-11-23')).toHaveLength(3);
    const off = preview.querySelector('[data-written-off="kid-two"]');
    expect(off).toHaveTextContent('Written off');
    expect(off).toHaveTextContent('2');
    const totals = screen.getByLabelText('Correction totals');
    expect(totals).toHaveTextContent('+4');
    expect(totals).toHaveTextContent('−0.20');
    api.corrections.apply.mockResolvedValue({ ok: true, value: { ...REPRICE, status: 'applied', postedRefs: ['batch:b1:kid-one:silver'] } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(api.corrections.apply).toHaveBeenCalledWith('b1', false));
    expect(await screen.findByText('batch:b1:kid-one:silver')).toBeInTheDocument();
    await waitFor(() => expect(api.corrections.list).toHaveBeenCalledTimes(2));
  });

  it('asks a second time when the server says NEEDS_CONFIRM, listing what is over', async () => {
    renderPage(<EconomyCorrections />, { path: PATH, at: '/admin/economy/corrections?kind=adjust&person=kid-one' });
    expect(await screen.findByRole('tab', { name: 'Adjust' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.change(screen.getByLabelText('Amount (− takes away)'), { target: { value: '80' } });
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'prize' } });
    api.corrections.plan.mockResolvedValue({ ok: true, value: { id: 'b3', kind: 'adjust', people: [{ person: 'kid-one', lines: [{ currency: 'gold', delta: 80, tranche: 'earned' }], writtenOff: 0 }] } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await waitFor(() => expect(api.corrections.plan).toHaveBeenCalledWith({ kind: 'adjust', person: 'kid-one', currency: 'gold', delta: 80, tranche: 'earned', reason: 'prize' }));
    api.corrections.apply.mockResolvedValueOnce({ ok: false, code: 'NEEDS_CONFIRM', message: 'confirm', details: { over: [{ person: 'kid-one', currency: 'gold', total: 80, limit: 50 }] } });
    fireEvent.click(await screen.findByRole('button', { name: 'Apply' }));
    expect(await screen.findByText(/over 50/)).toBeInTheDocument();
    api.corrections.apply.mockResolvedValueOnce({ ok: true, value: { id: 'b3', status: 'applied', postedRefs: [] } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm and apply' }));
    await waitFor(() => expect(api.corrections.apply).toHaveBeenLastCalledWith('b3', true));
  });

  it('shows PRECONDITION as the server words it and explains the ledger switch', async () => {
    renderPage(<EconomyCorrections />, { path: PATH, at: '/admin/economy/corrections?kind=backfill&week=2026-11-23' });
    fireEvent.change(await screen.findByLabelText('Reason'), { target: { value: 'missed' } });
    api.corrections.plan.mockResolvedValue({ ok: false, code: 'PRECONDITION', status: 409, message: "backfill and reprice need the ledger on the journal; until then 'paid' would read too low" });
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await waitFor(() => expect(api.corrections.plan).toHaveBeenCalledWith({ kind: 'backfill', weeks: ['2026-11-23'], people: undefined, reason: 'missed' }));
    expect(await screen.findByText("backfill and reprice need the ledger on the journal; until then 'paid' would read too low")).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Rollout' })).toHaveAttribute('href', '/admin/economy/rollout');
  });

  it('lists batches newest first and undoes an applied one, showing the refusal as is', async () => {
    renderPage(<EconomyCorrections />, { path: PATH, at: PATH });
    const table = await screen.findByLabelText('Correction batches');
    const rows = [...table.querySelectorAll('tbody tr')];
    // planned batches are hidden until asked for
    expect(rows.map((r) => r.getAttribute('data-batch'))).toEqual(['b0', 'bx']);
    expect(rows[0]).not.toHaveAttribute('role');
    expect(within(rows[0]).getByRole('button', { name: 'Open adjust b0' }).tagName).toBe('BUTTON');
    expect(within(rows[1]).queryByRole('button', { name: 'Undo' })).toBeNull();
    fireEvent.click(within(rows[0]).getByRole('button', { name: 'Undo' }));
    const modal = await screen.findByRole('dialog', { name: 'Undo this correction?' });
    api.corrections.undo.mockResolvedValueOnce({ ok: false, code: 'INSUFFICIENT', status: 402, message: 'acct:kid-one:wallet:gold no longer holds what this would take back; post an adjustment instead' });
    fireEvent.click(within(modal).getByRole('button', { name: 'Undo batch' }));
    expect(await within(modal).findByText('acct:kid-one:wallet:gold no longer holds what this would take back; post an adjustment instead')).toBeInTheDocument();
    api.corrections.undo.mockResolvedValueOnce({ ok: true, value: { ...APPLIED, status: 'undone' } });
    fireEvent.click(within(modal).getByRole('button', { name: 'Undo batch' }));
    await waitFor(() => expect(api.corrections.undo).toHaveBeenLastCalledWith('b0'));
    await waitFor(() => expect(api.corrections.list).toHaveBeenCalledTimes(2));
  });

  it('opens the whole batch in a drawer', async () => {
    renderPage(<EconomyCorrections />, { path: PATH, at: PATH });
    const table = await screen.findByLabelText('Correction batches');
    fireEvent.click(within(table).getByRole('button', { name: 'Open adjust b0' }));
    const drawer = await screen.findByRole('dialog', { name: 'adjust · b0' });
    expect(within(drawer).getByText('Whole batch')).toBeInTheDocument();
    expect(within(drawer).getByText(/batch:b0:kid-one:gold/)).toBeInTheDocument();
  });

  it('shows planned batches behind the switch', async () => {
    renderPage(<EconomyCorrections />, { path: PATH, at: PATH });
    const table = await screen.findByLabelText('Correction batches');
    expect(table.querySelector('[data-batch="bp"]')).toBeNull();
    fireEvent.click(screen.getByRole('switch', { name: 'Show planned (1)' }));
    const rows = [...screen.getByLabelText('Correction batches').querySelectorAll('tbody tr')];
    expect(rows.map((r) => r.getAttribute('data-batch'))).toEqual(['bp', 'b0', 'bx']);
  });

  it('offers the configured coins with their precision', async () => {
    renderPage(<EconomyCorrections />, { path: PATH, at: PATH });
    await waitFor(() => expect(api.settings.get).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('textbox', { name: 'Coin' }));
    expect(await screen.findByRole('option', { name: 'bronze' })).toBeInTheDocument();
  });

  it('drops a plan answer that arrives after the form changed', async () => {
    renderPage(<EconomyCorrections />, { path: PATH, at: '/admin/economy/corrections?kind=adjust&person=kid-one' });
    fireEvent.change(await screen.findByLabelText('Amount (− takes away)'), { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'prize' } });
    let resolve;
    api.corrections.plan.mockReturnValue(new Promise((r) => { resolve = r; }));
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await waitFor(() => expect(api.corrections.plan).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'prize, changed' } });
    resolve({ ok: true, value: { id: 'old', kind: 'adjust', people: [{ person: 'kid-one', lines: [{ currency: 'gold', delta: 3 }], writtenOff: 0 }] } });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByLabelText('Correction preview')).toBeNull();
    expect(screen.getByRole('button', { name: 'Preview' })).toBeEnabled();
  });

  it('shows STALE_PREVIEW from apply as the server words it', async () => {
    renderPage(<EconomyCorrections />, { path: PATH, at: '/admin/economy/corrections?kind=adjust&person=kid-one' });
    fireEvent.change(await screen.findByLabelText('Amount (− takes away)'), { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'prize' } });
    api.corrections.plan.mockResolvedValue({ ok: true, value: { id: 'b4', kind: 'adjust', people: [{ person: 'kid-one', lines: [{ currency: 'gold', delta: 3 }], writtenOff: 0 }] } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    api.corrections.apply.mockResolvedValue({ ok: false, code: 'STALE_PREVIEW', status: 409, message: 'the journal has changed since this preview; plan it again' });
    fireEvent.click(await screen.findByRole('button', { name: 'Apply' }));
    expect(await screen.findByText('the journal has changed since this preview; plan it again')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Rollout' })).toBeNull();
  });

  it('starts the form again when the query changes', async () => {
    renderPage(<><Link to="/admin/economy/corrections?kind=reprice&week=2026-11-23">next week</Link><EconomyCorrections /></>,
      { path: PATH, at: '/admin/economy/corrections?kind=backfill&week=2026-11-16' });
    expect(within(await screen.findByLabelText('Weeks')).getByText('2026-11-16')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', { name: 'next week' }));
    expect(await within(screen.getByLabelText('Weeks')).findByText('2026-11-23')).toBeInTheDocument();
    expect(within(screen.getByLabelText('Weeks')).queryByText('2026-11-16')).toBeNull();
    expect(screen.getByRole('tab', { name: 'Reprice' })).toHaveAttribute('aria-selected', 'true');
  });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';

const api = vi.hoisted(() => ({ overview: vi.fn(), earnRules: { get: vi.fn(), replace: vi.fn(), history: vi.fn(), whatIf: vi.fn() } }));
vi.mock('../economyAdminApi.js', () => ({ economyAdminApi: api }));
const logged = vi.hoisted(() => []);
vi.mock('@/lib/logging/Logger.js', () => ({ default: () => ({ child: () => ({ info: (e, d) => logged.push([e, d]), debug() {}, warn() {}, error() {} }) }) }));
const notify = vi.hoisted(() => vi.fn());
vi.mock('@mantine/notifications', () => ({ notifications: { show: notify } }));

import EarnRulesForm, { parseThresholds, thresholdsText } from './EarnRulesForm.jsx';
import { renderPage } from '../testHarness.jsx';

const KINDS = ['unit', 'section-day', 'section-week', 'day-met', 'week-met', 'ring-threshold', 'ring-contest', 'milestone'];
const RULESET = {
  revision: 3, revisedAt: '2026-11-20T10:00:00Z', revisedBy: 'grown-up', currency: 'silver', makeup: { percent: 50 },
  rules: [
    { id: 'korean-daily', label: 'Korean (each day done)', kind: 'section-day', match: { subject: 'language' }, reward: { silver: 2, gems: 0 } },
    { id: 'rings', label: 'Rings', kind: 'ring-threshold', match: {}, reward: { silver: 0, gems: 0 }, rate: { rings: 100, silver: 1 }, thresholds: [{ at: 250, reward: { silver: 2, gems: 0 } }] },
    { id: 'race-pb', label: 'Personal best', kind: 'milestone', match: { activity: 'race-pb' }, reward: { silver: 1, gems: 1 }, cap: { per: 'week', count: 3 }, makeup: { percent: 0 } },
  ],
  users: { 'kid-one': { multiplier: 2 } },
};

beforeEach(() => {
  cleanup(); notify.mockReset(); logged.length = 0;
  api.overview.mockReset(); Object.values(api.earnRules).forEach((f) => f.mockReset());
  api.earnRules.get.mockResolvedValue({ ok: true, value: { ruleset: RULESET, kinds: KINDS } });
  api.overview.mockResolvedValue({ ok: true, value: { kids: [], roster: [{ person: 'kid-one', name: 'Kid One' }, { person: 'kid-two', name: 'Kid Two' }] } });
});

const ruleRow = (id) => document.querySelector(`[data-rule="${id}"]`);

describe('EarnRulesForm', () => {
  it('shows one row per rule with what it pays, its makeup penalty and its cap', async () => {
    renderPage(<EarnRulesForm />);
    expect(await screen.findByDisplayValue('Korean (each day done)')).toBeInTheDocument();
    expect(screen.getByText(/Revision 3, saved/)).toBeInTheDocument();
    expect(within(ruleRow('korean-daily')).getByLabelText('korean-daily silver')).toHaveValue('2');
    expect(within(ruleRow('korean-daily')).getByLabelText('korean-daily subject')).toHaveValue('language');
    expect(within(ruleRow('rings')).getByLabelText('rings thresholds')).toHaveValue('250:2');
    expect(within(ruleRow('race-pb')).getByLabelText('race-pb cap')).toHaveValue('3');
    expect(within(ruleRow('race-pb')).getByLabelText('race-pb makeup')).toHaveValue('0');
    expect(screen.getByLabelText('household makeup')).toHaveValue('50');
  });

  it('edits rates, removes a rule, adds one and saves the document (rules + makeup, users left to the server)', async () => {
    renderPage(<EarnRulesForm />);
    await screen.findByDisplayValue('Korean (each day done)');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.change(within(ruleRow('korean-daily')).getByLabelText('korean-daily silver'), { target: { value: '3' } });
    // typed a character at a time: the text is never rewritten under the cursor
    const th = within(ruleRow('rings')).getByLabelText('rings thresholds');
    const typed = '250:2, 500:4+1';
    for (let n = '250:2'.length + 1; n <= typed.length; n += 1) {
      fireEvent.change(th, { target: { value: typed.slice(0, n) } });
      expect(th).toHaveValue(typed.slice(0, n));
    }
    fireEvent.blur(th);
    expect(th).toHaveValue('250:2, 500:4+1');
    fireEvent.click(within(ruleRow('race-pb')).getByRole('button', { name: 'Remove race-pb' }));
    fireEvent.change(screen.getByLabelText('New rule id'), { target: { value: 'green-day' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add rule' }));
    api.earnRules.replace.mockResolvedValue({ ok: true, value: { ...RULESET, revision: 4 } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.earnRules.replace).toHaveBeenCalledTimes(1));
    const doc = api.earnRules.replace.mock.calls[0][0];
    expect(Object.keys(doc).sort()).toEqual(['makeup', 'rules']);
    expect(doc.makeup).toEqual({ percent: 50 });
    expect(doc.rules.map((r) => r.id)).toEqual(['korean-daily', 'rings', 'green-day']);
    expect(doc.rules[0].reward).toEqual({ silver: 3, gems: 0 });
    expect(doc.rules[1].thresholds).toEqual([{ at: 250, reward: { silver: 2 } }, { at: 500, reward: { silver: 4, gems: 1 } }]);
    expect(doc.rules[2]).toEqual({ id: 'green-day', label: 'green-day', kind: 'day-met', reward: { silver: 1, gems: 0 } });
    await waitFor(() => expect(notify).toHaveBeenCalledWith(expect.objectContaining({ title: 'Earn rules saved', message: 'Revision 4.' })));
    await waitFor(() => expect(api.earnRules.get).toHaveBeenCalledTimes(2));
  });

  it('shows the server refusal as is', async () => {
    renderPage(<EarnRulesForm />);
    await screen.findByDisplayValue('Korean (each day done)');
    fireEvent.change(within(ruleRow('korean-daily')).getByLabelText('korean-daily subject'), { target: { value: '' } });
    api.earnRules.replace.mockResolvedValue({ ok: false, code: 'ERROR', message: 'rules[0] (section-day) needs match.subject' });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('rules[0] (section-day) needs match.subject')).toBeInTheDocument();
    // the emptied match field is removed, not sent as ''
    expect(api.earnRules.replace.mock.calls[0][0].rules[0].match).toEqual({});
  });

  it('loads an earlier revision into the editor from the history', async () => {
    api.earnRules.history.mockResolvedValue({ ok: true, value: [{ ...RULESET, revision: 2, rules: [RULESET.rules[0]] }] });
    renderPage(<EarnRulesForm />);
    await screen.findByDisplayValue('Korean (each day done)');
    fireEvent.click(screen.getByRole('button', { name: 'History' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Load into editor' }));
    expect(screen.getByText('Revision 2 is loaded into the editor. Save makes it the next revision.')).toBeInTheDocument();
    expect(ruleRow('rings')).toBeNull();
    expect(screen.getByRole('button', { name: 'Save' })).not.toBeDisabled();
  });

  it('what-if: paid against the current rules per child, with the way to Corrections', async () => {
    // The server's shape: a map per currency (CorrectionsService.weekRows).
    api.earnRules.whatIf.mockResolvedValue({ ok: true, value: { ledgerStore: 'journal', rows: [
      { person: 'kid-one', week: '2026-11-23', paid: { silver: 20, gems: 1 }, owed: { silver: 26, gems: 1 } },
      { person: 'kid-two', week: '2026-11-23', paid: { silver: 12, gems: 0 }, owed: { silver: 12, gems: 0 } },
    ] } });
    renderPage(<EarnRulesForm />);
    await screen.findByDisplayValue('Korean (each day done)');
    fireEvent.change(screen.getByLabelText('Study week (any day of it; empty: this week)'), { target: { value: '2026-11-25' } });
    fireEvent.click(screen.getByRole('button', { name: 'Compare' }));
    await waitFor(() => expect(api.earnRules.whatIf).toHaveBeenCalledWith('2026-11-25'));
    const table = await screen.findByLabelText('What if');
    const one = table.querySelector('[data-person="kid-one"]');
    expect(within(one).getByText('Kid One')).toBeInTheDocument();
    expect(within(one).getByTitle('20 silver')).toBeInTheDocument();
    expect(within(one).getByTitle('26 silver')).toBeInTheDocument();
    expect(within(one).getByTitle('6 silver')).toHaveTextContent('+6');
    expect(within(one).getByRole('link', { name: 'Backfill…' })).toHaveAttribute('href', '/admin/economy/corrections?kind=backfill&week=2026-11-23&person=kid-one');
    const two = table.querySelector('[data-person="kid-two"]');
    expect(within(two).getByText('no difference')).toBeInTheDocument();
    expect(within(two).queryByRole('link')).toBeNull();
  });

  it('what-if: a difference in gems alone counts, and a clawback leads to Reprice', async () => {
    api.earnRules.whatIf.mockResolvedValue({ ok: true, value: { ledgerStore: 'journal', rows: [
      { person: 'kid-one', week: '2026-11-23', paid: { silver: 5, gems: 0 }, owed: { silver: 5, gems: 2 } },
      { person: 'kid-two', week: '2026-11-23', paid: { silver: 9 }, owed: { silver: 4 } },
    ] } });
    renderPage(<EarnRulesForm />);
    await screen.findByDisplayValue('Korean (each day done)');
    fireEvent.click(screen.getByRole('button', { name: 'Compare' }));
    const table = await screen.findByLabelText('What if');
    const one = table.querySelector('[data-person="kid-one"]');
    expect(within(one).getAllByTitle('2 gems').at(-1)).toHaveTextContent('+2');
    expect(within(one).getByRole('link', { name: 'Backfill…' })).toBeInTheDocument();
    expect(within(one).queryByText(/NaN/)).toBeNull();
    const two = table.querySelector('[data-person="kid-two"]');
    expect(within(two).getByTitle('-5 silver')).toHaveTextContent('−5');
    expect(within(two).getByRole('link', { name: 'Reprice…' })).toHaveAttribute('href', '/admin/economy/corrections?kind=reprice&week=2026-11-23&person=kid-two');
  });

  it('what-if: gems overpaid alone leads to Adjust (reprice takes silver only); an unknown child is not compared', async () => {
    api.earnRules.whatIf.mockResolvedValue({ ok: true, value: { ledgerStore: 'journal', rows: [
      { person: 'kid-one', week: '2026-11-23', paid: { silver: 5, gems: 3 }, owed: { silver: 5, gems: 1 } },
      { person: 'kid-two', week: '2026-11-23', paid: { silver: 4, gems: 0 }, owed: null },
    ] } });
    renderPage(<EarnRulesForm />);
    await screen.findByDisplayValue('Korean (each day done)');
    fireEvent.click(screen.getByRole('button', { name: 'Compare' }));
    const table = await screen.findByLabelText('What if');
    const one = table.querySelector('[data-person="kid-one"]');
    expect(within(one).queryByRole('link', { name: 'Reprice…' })).toBeNull();
    expect(within(one).getByRole('link', { name: 'Adjust…' })).toHaveAttribute('href', '/admin/economy/kids/kid-one');
    const two = table.querySelector('[data-person="kid-two"]');
    expect(within(two).getByText(/not compared: the earnings preview does not know this child/)).toBeInTheDocument();
    expect(within(two).queryByRole('link')).toBeNull();
    expect(screen.getByTestId('what-if-note')).toHaveTextContent('Backfill pays only the earning lines the payout has not paid yet');
  });

  it('what-if before the ledger switch: a banner, no differences and no Backfill or Reprice', async () => {
    api.earnRules.whatIf.mockResolvedValue({ ok: true, value: { ledgerStore: 'per-user', rows: [
      { person: 'kid-one', week: '2026-11-23', paid: { silver: 0 }, owed: { silver: 26 } },
    ] } });
    renderPage(<EarnRulesForm />);
    await screen.findByDisplayValue('Korean (each day done)');
    fireEvent.click(screen.getByRole('button', { name: 'Compare' }));
    const table = await screen.findByLabelText('What if');
    expect(screen.getByTestId('ledger-not-switched')).toHaveTextContent("Children's coins are still in the per-user ledgers");
    const one = table.querySelector('[data-person="kid-one"]');
    expect(within(one).getByText('not compared until the ledger switch')).toBeInTheDocument();
    expect(within(one).queryByRole('link')).toBeNull();
    expect(within(one).getByText('Backfill…')).toHaveAttribute('aria-disabled', 'true');
  });

  it('writes thresholds while typing only once the text is complete, and on blur', async () => {
    renderPage(<EarnRulesForm />);
    await screen.findByDisplayValue('Korean (each day done)');
    const th = within(ruleRow('rings')).getByLabelText('rings thresholds');
    fireEvent.change(th, { target: { value: '250:2, 7' } });
    fireEvent.change(th, { target: { value: '250:2, 75' } });
    fireEvent.change(th, { target: { value: '250:2, 750:' } });
    expect(th).toHaveValue('250:2, 750:');
    fireEvent.change(th, { target: { value: '250:2, 750:6' } });
    fireEvent.change(th, { target: { value: '250:2, 750:6+' } });
    fireEvent.change(th, { target: { value: '250:2, 750:6+2' } });
    api.earnRules.replace.mockResolvedValue({ ok: true, value: { ...RULESET, revision: 4 } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.earnRules.replace).toHaveBeenCalled());
    expect(api.earnRules.replace.mock.calls[0][0].rules[1].thresholds).toEqual([{ at: 250, reward: { silver: 2 } }, { at: 750, reward: { silver: 6, gems: 2 } }]);
  });

  it('round-trips threshold text', () => {
    const list = parseThresholds('250:2, 500:3+1');
    expect(list).toEqual([{ at: 250, reward: { silver: 2 } }, { at: 500, reward: { silver: 3, gems: 1 } }]);
    expect(thresholdsText(list)).toBe('250:2, 500:3+1');
  });
});

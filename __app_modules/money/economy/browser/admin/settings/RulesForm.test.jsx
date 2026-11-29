import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';

const api = vi.hoisted(() => ({ settings: { get: vi.fn(), draft: vi.fn(), discard: vi.fn(), save: vi.fn(), history: vi.fn(), rollback: vi.fn() } }));
vi.mock('../economyAdminApi.js', () => ({ economyAdminApi: api }));
vi.mock('@/lib/logging/Logger.js', () => ({ default: () => ({ child: () => ({ info() {}, debug() {}, warn() {}, error() {} }) }) }));
vi.mock('@mantine/notifications', () => ({ notifications: { show: vi.fn() } }));

import AreaForm from './AreaForm.jsx';
import RulesForm from './RulesForm.jsx';
import { renderPage, settingsValue, draftValue } from '../testHarness.jsx';

const HOURS = {
  id: 'game-time-hours',
  applies_to: { product: 'game-time' },
  when: [{ any: [{ day_type: ['school-day'], time_after: '15:30', time_before: '20:00' }, { day_type: ['weekend'] }] }],
  message: 'After school only.',
  per_person_override: { 'kid-one': [{ per: 'week', minutes: 300 }] },
};
const MARKET = {
  mode: 'dry-run',
  currencies: { silver: {}, gold: {} },
  products: { 'game-time': { kind: 'metered' } },
  offers: { quick: { product: 'game-time' } },
  policies: [HOURS, { id: 'caps', applies_to: { product: 'game-time' }, limits: [{ per: 'week', minutes: 240 }] }],
  gates: { 'schoolwork-done': { entitlement: 'piano.games' } },
};
const page = () => renderPage(<AreaForm area="rules" title="Rules" keys={['policies', 'gates']} Form={RulesForm} />);
const policy = (id) => document.querySelector(`[data-policy="${id}"]`);
const previewPatch = async () => {
  api.settings.draft.mockResolvedValue(draftValue());
  fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
  await waitFor(() => expect(api.settings.draft).toHaveBeenCalled());
  return api.settings.draft.mock.calls.at(-1)[1];
};

beforeEach(() => {
  cleanup(); Object.values(api.settings).forEach((f) => f.mockReset());
  api.settings.get.mockResolvedValue(settingsValue(MARKET));
});

describe('RulesForm', () => {
  it('edits an any-of condition and a limit, keeping keys the form does not show', async () => {
    page();
    await screen.findByDisplayValue('game-time-hours');
    fireEvent.change(within(policy('game-time-hours')).getAllByLabelText('Until (HH:MM)')[0], { target: { value: '19:30' } });
    fireEvent.change(within(policy('caps')).getByLabelText('At most'), { target: { value: '200' } });
    const patch = await previewPatch();
    expect(patch.policies[0].when[0].any[0]).toEqual({ day_type: ['school-day'], time_after: '15:30', time_before: '19:30' });
    expect(patch.policies[0].per_person_override).toEqual(HOURS.per_person_override);
    expect(patch.policies[1].limits).toEqual([{ per: 'week', minutes: 200 }]);
    expect(patch.gates).toEqual(MARKET.gates);
  });

  it('adds a policy for an offer with a gate condition and a coin limit; adds a gate', async () => {
    page();
    await screen.findByDisplayValue('caps');
    fireEvent.click(screen.getByRole('button', { name: 'Add policy' }));
    const p = policy('new-policy');
    fireEvent.click(within(p).getByRole('textbox', { name: 'Offer' }));
    fireEvent.click(await screen.findByRole('option', { name: 'quick' }));
    fireEvent.click(within(policy('new-policy')).getByRole('button', { name: 'Add condition' }));
    fireEvent.click(within(policy('new-policy')).getByRole('textbox', { name: 'Gate open' }));
    fireEvent.click(await screen.findByRole('option', { name: 'schoolwork-done' }));
    fireEvent.click(within(policy('new-policy')).getByRole('button', { name: 'Add limit' }));
    fireEvent.click(within(policy('new-policy')).getByRole('textbox', { name: 'Of' }));
    fireEvent.click(await screen.findByRole('option', { name: 'silver' }));
    fireEvent.change(within(policy('new-policy')).getByLabelText('At most'), { target: { value: '50' } });
    fireEvent.click(within(policy('new-policy')).getByRole('textbox', { name: 'On fail' }));
    fireEvent.click(await screen.findByRole('option', { name: 'parent-approval' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add gate' }));
    fireEvent.change(within(document.querySelector('[data-row="new-gate"]')).getByLabelText('Entitlement'), { target: { value: 'school.done' } });
    const patch = await previewPatch();
    expect(patch.policies[2]).toEqual({
      id: 'new-policy', applies_to: { offer: 'quick' }, when: [{ gate: 'schoolwork-done' }],
      limits: [{ per: 'week', silver: 50 }], on_fail: 'parent-approval',
    });
    expect(patch.gates['new-gate']).toEqual({ entitlement: 'school.done' });
  });

  it('switching "Any of" back to "All of" keeps every alternative as its own condition', async () => {
    page();
    await screen.findByDisplayValue('game-time-hours');
    fireEvent.click(within(policy('game-time-hours')).getAllByText('All of these')[0]);
    const patch = await previewPatch();
    expect(patch.policies[0].when).toEqual(HOURS.when[0].any);
  });

  it('shows an error named by policy id on that policy', async () => {
    page();
    await screen.findByDisplayValue('caps');
    api.settings.draft.mockResolvedValue(draftValue({ errors: [{ path: 'policies.caps.applies_to.product', message: 'unknown product game-time' }] }));
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    // on the policy's own card, found by id even though the policy is a list item
    const card = policy('caps').closest('.mantine-Card-root');
    expect(await within(card).findByRole('alert')).toHaveTextContent('policies.caps.applies_to.product: unknown product game-time');
    expect(within(policy('game-time-hours').closest('.mantine-Card-root')).queryByRole('alert')).toBeNull();
    expect(within(screen.getByLabelText('Errors')).getByText('policies.caps.applies_to.product')).toBeInTheDocument();
  });
});

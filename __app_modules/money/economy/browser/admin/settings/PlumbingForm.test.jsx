import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, cleanup, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({ settings: { get: vi.fn(), draft: vi.fn(), discard: vi.fn(), save: vi.fn(), history: vi.fn(), rollback: vi.fn() } }));
vi.mock('../economyAdminApi.js', () => ({ economyAdminApi: api }));
vi.mock('@/lib/logging/Logger.js', () => ({ default: () => ({ child: () => ({ info() {}, debug() {}, warn() {}, error() {} }) }) }));
vi.mock('@mantine/notifications', () => ({ notifications: { show: vi.fn() } }));

import AreaForm from './AreaForm.jsx';
import PlumbingForm from './PlumbingForm.jsx';
import { AREAS } from './areas.js';
import { renderPage, settingsValue, draftValue } from '../testHarness.jsx';

const KEYS = AREAS.find((a) => a.id === 'plumbing').keys;
const MARKET = { mode: 'dry-run', currencies: { silver: {}, gold: {} }, identity: { intent_ttl_ms: 60000 }, admin: { confirm_over: { gold: 50, silver: 500 } } };
const page = () => renderPage(<AreaForm area="plumbing" title="Plumbing" keys={KEYS} Form={PlumbingForm} />);

beforeEach(() => {
  cleanup(); Object.values(api.settings).forEach((f) => f.mockReset());
  api.settings.get.mockResolvedValue(settingsValue(MARKET));
});

describe('PlumbingForm', () => {
  it('edits timeouts in seconds, the confirm threshold per coin, parents, rounding and when policies are checked', async () => {
    page();
    fireEvent.change(await screen.findByLabelText('A touch request lasts (s)'), { target: { value: '90' } });
    fireEvent.change(screen.getByLabelText('Corrections over this per child need a second confirm: gold'), { target: { value: '20' } });
    const parents = screen.getByRole('textbox', { name: 'Parents (empty: the fitness admins)' });
    fireEvent.change(parents, { target: { value: 'grown-up' } });
    fireEvent.keyDown(parents, { key: 'Enter' });
    fireEvent.click(screen.getByRole('textbox', { name: 'Price rounding' }));
    fireEvent.click(await screen.findByRole('option', { name: 'nearest' }));
    fireEvent.click(screen.getByRole('textbox', { name: 'Check policies at' }));
    fireEvent.click(await screen.findByRole('option', { name: 'continuous' }));
    api.settings.draft.mockResolvedValue(draftValue());
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await waitFor(() => expect(api.settings.draft).toHaveBeenCalled());
    const patch = api.settings.draft.mock.calls[0][1];
    expect(patch.identity).toEqual({ intent_ttl_ms: 90000 });
    expect(patch.admin).toEqual({ confirm_over: { gold: 20, silver: 500 } });
    expect(patch.parents).toEqual(['grown-up']);
    expect(patch.price_rounding).toBe('nearest');
    expect(patch.policy_check_at).toEqual(['continuous']);
    expect(patch.jobs).toBeNull();
  });

  it('labels the job timers as applying after a restart', async () => {
    page();
    for (const label of ['Sweep every (s)', 'Integrity check every (min)', 'Poll feeds every (min)']) {
      const input = await screen.findByLabelText(label);
      expect(document.getElementById(input.getAttribute('aria-describedby')?.split(' ')[0] || '')?.textContent || '').toContain('applies after a restart');
    }
  });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, cleanup, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({ settings: { get: vi.fn(), draft: vi.fn(), discard: vi.fn(), save: vi.fn(), history: vi.fn(), rollback: vi.fn() } }));
vi.mock('../economyAdminApi.js', () => ({ economyAdminApi: api }));
vi.mock('@/lib/logging/Logger.js', () => ({ default: () => ({ child: () => ({ info() {}, debug() {}, warn() {}, error() {} }) }) }));
vi.mock('@mantine/notifications', () => ({ notifications: { show: vi.fn() } }));

import AreaForm from './AreaForm.jsx';
import GameTimeForm from './GameTimeForm.jsx';
import { renderPage, settingsValue, draftValue } from '../testHarness.jsx';

const KEYS = ['metered', 'multiplayer', 'arcade', 'entitlement'];
const MARKET = {
  mode: 'dry-run',
  products: { 'game-time': { kind: 'metered' } },
  metered: { settle_step_ms: 60000, warnings: [{ remaining_ms: 180000, say: 'Three minutes left.' }] },
  multiplayer: { billing: 'each-pays-own' },
};
const page = () => renderPage(<AreaForm area="game-time" title="Game time" keys={KEYS} Form={GameTimeForm} />);
const previewPatch = async () => {
  api.settings.draft.mockResolvedValue(draftValue());
  fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
  await waitFor(() => expect(api.settings.draft).toHaveBeenCalled());
  return api.settings.draft.mock.calls.at(-1)[1];
};

beforeEach(() => {
  cleanup(); Object.values(api.settings).forEach((f) => f.mockReset());
  api.settings.get.mockResolvedValue(settingsValue(MARKET, { defaultsUsed: ['metered.blind_grace_ms'], config: { ...MARKET, metered: { ...MARKET.metered, blind_grace_ms: 90000 } } }));
});

describe('GameTimeForm', () => {
  it('edits warnings in minutes, co-op billing and the arcade, stored in ms', async () => {
    page();
    expect(await screen.findByText('On default: 90000 ms')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('With time left (min)'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add warning' }));
    fireEvent.change(screen.getAllByLabelText('Spoken')[1], { target: { value: 'One minute left.' } });
    fireEvent.change(screen.getByLabelText('Co-op factor'), { target: { value: '0.75' } });
    fireEvent.change(screen.getByLabelText('Co-op from (players)'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('textbox', { name: 'Unpaid play' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Allow' }));
    const patch = await previewPatch();
    expect(patch.metered.warnings).toEqual([{ remaining_ms: 120000, say: 'Three minutes left.' }, { remaining_ms: 120000, say: 'One minute left.' }]);
    expect(patch.metered.settle_step_ms).toBe(60000);
    expect(patch.multiplayer).toEqual({ billing: 'each-pays-own', coop_rate: { factor: 0.75, min_players: 2 } });
    expect(patch.arcade).toEqual({ unpaid: 'allow' });
    expect(patch.entitlement).toBeNull();
  });
});

import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CameraControls from './CameraControls.jsx';

const api = vi.hoisted(() => ({ DaylightAPI: vi.fn() }));
vi.mock('../../../../frontend/src/lib/api.mjs', () => api);

const logger = { info: vi.fn(), warn: vi.fn(), debug: vi.fn() };
let ha; // what HA reports now: { state, lastChanged }

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-12-02T10:00:00Z') });
  ha = { state: 'off', lastChanged: '2026-12-02T09:00:00Z' };
  api.DaylightAPI.mockReset();
  api.DaylightAPI.mockImplementation(async (path, body, method) => {
    if (method === 'POST') return { ok: true };
    return { controls: [{ id: 'floodlight', type: 'light', label: 'Floodlight', name: 'Garage light', ...ha }] };
  });
});
afterEach(() => vi.useRealTimers());

const posts = () => api.DaylightAPI.mock.calls.filter(c => c[2] === 'POST');
const mount = async () => {
  render(<CameraControls cameraId="drive" logger={logger} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
};
const press = async () => {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Floodlight' })); await vi.advanceTimersByTimeAsync(0); });
};
const wait = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe('camera light settles on a fresh reading', () => {
  it('a lagging HA read keeps "Turning on...", then closes on the first fresh on', async () => {
    await mount();
    await press();
    expect(posts()[0][1]).toEqual({ action: 'on' });
    await wait(3000); // HA still reports off (stale stamp)
    expect(screen.getByText(/Turning on/)).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
    ha = { state: 'on', lastChanged: new Date(Date.now()).toISOString() };
    await wait(1100);
    expect(screen.queryByText(/Turning on/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Floodlight' }).className).toContain('active');
  });

  it('a timeout shows "The garage light didn\'t turn on" and then the actual', async () => {
    await mount();
    await press();
    await wait(15_500);
    expect(screen.getByRole('status').textContent).toBe("The garage light didn't turn on");
    expect(screen.getByRole('button', { name: 'Floodlight' }).className).not.toContain('active');
    await wait(4500);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('an entity already in the target state (stale stamp) closes at once', async () => {
    await mount();
    await press(); // sends on
    ha = { state: 'on', lastChanged: '2026-12-02T08:00:00Z' }; // already on: last_changed never moved
    await wait(1100);
    expect(screen.queryByText(/Turning on/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Floodlight' }).className).toContain('active');
  });

  it('a second press while pending supersedes with the opposite explicit target', async () => {
    await mount();
    await press();
    await press();
    expect(posts().map(c => c[1].action)).toEqual(['on', 'off']);
    expect(screen.getByRole('button', { name: 'Floodlight' }).disabled).toBe(false);
  });
});

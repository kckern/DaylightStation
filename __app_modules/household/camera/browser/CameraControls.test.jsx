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

  it('a refused command shows words naming the device, not the raw error', async () => {
    api.DaylightAPI.mockImplementation(async (path, body, method) => {
      if (method === 'POST') throw new Error('HTTP 500');
      return { controls: [{ id: 'floodlight', type: 'light', label: 'Floodlight', name: 'Garage light', ...ha }] };
    });
    await mount();
    await press();
    expect(screen.getByRole('status').textContent).toBe("The garage light didn't turn on: HTTP 500");
    expect(screen.queryByRole('alert')).toBeNull();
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

  const holdPosts = () => {
    const releases = [];
    api.DaylightAPI.mockImplementation(async (path, body, method) => {
      if (method === 'POST') { await new Promise(r => { releases.push(r); }); return { ok: true }; }
      return { controls: [{ id: 'floodlight', type: 'light', label: 'Floodlight', name: 'Garage light', ...ha }] };
    });
    return releases;
  };

  it('a press while the first POST is still in flight shows at once and is sent after it', async () => {
    const releases = holdPosts();
    await mount();
    await press(); // on, POST held open
    await press(); // off, while the first is in flight
    expect(screen.getByRole('button', { name: 'Floodlight' }).className).not.toContain('active');
    expect(posts().map(c => c[1].action)).toEqual(['on']);
    await act(async () => { releases[0](); await vi.advanceTimersByTimeAsync(0); });
    expect(posts().map(c => c[1].action)).toEqual(['on', 'off']);
    releases[1]();
  });

  it('three presses in 200 ms send the first and the newest only', async () => {
    const releases = holdPosts();
    await mount();
    await press(); // on
    await wait(100);
    await press(); // off (queued)
    await wait(100);
    await press(); // on (replaces the queued off)
    expect(screen.getByText(/Turning on/)).toBeTruthy();
    await act(async () => { releases[0](); await vi.advanceTimersByTimeAsync(0); });
    expect(posts().map(c => c[1].action)).toEqual(['on', 'on']);
    releases[1]();
    expect(logger.info).toHaveBeenCalledWith('intent.send.superseded', expect.objectContaining({ controlId: 'floodlight', target: 'off' }));
  });

  it('a press that waited over 5 s for its turn is dropped with words', async () => {
    const releases = holdPosts();
    await mount();
    await press(); // on
    await press(); // off (queued)
    await press(); // on (queued; HA still reads off, so the intent stays open)
    await wait(5100);
    await act(async () => { releases[0](); await vi.advanceTimersByTimeAsync(0); });
    expect(posts()).toHaveLength(1);
    expect(screen.getByRole('status').textContent).toBe("The garage light didn't turn on: Too slow to send; try again");
  });

  it('a later poll that closed the intent is not overwritten by an older read', async () => {
    await mount();
    await press();
    ha = { state: 'on', lastChanged: new Date(Date.now()).toISOString() };
    await wait(1100);
    expect(screen.getByRole('button', { name: 'Floodlight' }).className).toContain('active');
    const gets = api.DaylightAPI.mock.calls.filter(c => c[2] !== 'POST').length;
    await wait(3000);
    expect(screen.getByRole('button', { name: 'Floodlight' }).className).toContain('active');
    expect(api.DaylightAPI.mock.calls.filter(c => c[2] !== 'POST').length).toBe(gets); // no reload after the POST, poll stops once closed
  });
});

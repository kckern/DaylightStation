// The Devices row's "Queue what others send is on" notice reads the same
// toggle:addOnly intent as More ⋯ (Review Focus 1): Turn off hides it at once,
// it stays hidden under a stale report, and Turn off is never disabled.
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';

vi.mock("./houseLog.js", () => {
  const stub = new Proxy({}, { get: (t, k) => (t[k] ??= vi.fn()) });
  return { default: stub };
});
vi.mock("../logging/mediaLog.js", () => {
  const stub = new Proxy({}, { get: (t, k) => (t[k] ??= vi.fn()) });
  return { default: stub, mediaLog: stub };
});

import { AddOnlyNotice } from "./RowExtras.jsx";
import { PeekContext } from "../peek/PeekContext.js";
import { DispatchContext } from "../cast/DispatchProvider.jsx";
import { createFleetStore } from "../fleet/fleetStore.js";
import { createAckRouter } from "../peek/ackRouter.js";
import { createIntentStore } from "../peek/intent.js";
import { createRemoteSessionController } from "../peek/RemoteSessionController.js";

const T0 = Date.parse('2026-12-02T12:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const controlsOf = (addOnly) => ({ addOnly, endOfQueue: 'stop', stopAfterCurrent: false, sleepTimer: null, sleepResume: null, countdown: null, endOfQueueStatus: null, notes: [] });
const snap = (addOnly) => ({ sessionId: 's1', state: 'playing', position: 1, currentItem: { contentId: 'plex:1', title: 'A' }, config: {}, controls: controlsOf(addOnly) });

let fleetStore; let ackRouter; let intents; let ctl; let http; let n;

function Row({ addOnly }) {
  const peek = { getController: (id) => (id === 'office' ? ctl : null), intents };
  return (
    <MantineProvider>
      <DispatchContext.Provider value={{ recordLocal: vi.fn(), resolveLocal: vi.fn() }}>
        <PeekContext.Provider value={peek}>
          <AddOnlyNotice deviceId="office" name="Office" controls={controlsOf(addOnly)} />
        </PeekContext.Provider>
      </DispatchContext.Provider>
    </MantineProvider>
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  fleetStore = createFleetStore();
  ackRouter = createAckRouter();
  http = vi.fn(async () => ({ ok: true }));
  n = 0;
  intents = createIntentStore({ fleetStore, nameOf: () => 'Office' });
  ctl = createRemoteSessionController({ deviceId: 'office', fleetStore, ackRouter, http, randomUuid: () => `cmd-${++n}`, intentStore: intents });
  fleetStore.receive({ deviceId: 'office', snapshot: snap(true), ts: iso(T0 - 1000) });
});

afterEach(() => {
  ctl?.destroy();
  intents?.destroy();
  vi.useRealTimers();
});

describe('AddOnlyNotice on the intent store', () => {
  it('Turn off hides the notice at once and it stays hidden under a stale report', async () => {
    const view = render(<Row addOnly />);
    const off = screen.getByTestId('house-add-only-off-office');
    expect(off).toBeEnabled();
    fireEvent.click(off);
    expect(screen.queryByTestId('house-add-only-office')).toBeNull();
    expect(http).toHaveBeenCalledWith('api/v1/device/office/session/add-only', expect.objectContaining({ enabled: false }), 'PUT');
    await act(async () => { ackRouter.resolve({ commandId: 'cmd-1', ok: true, appliedAt: iso(T0 + 500) }); });
    act(() => { vi.advanceTimersByTime(4_500); });
    // The heartbeat in flight when the command landed, still saying on.
    act(() => { fleetStore.receive({ deviceId: 'office', snapshot: snap(true), ts: iso(T0 + 400) }); });
    view.rerender(<Row addOnly />);
    expect(screen.queryByTestId('house-add-only-office')).toBeNull();
    act(() => { fleetStore.receive({ deviceId: 'office', snapshot: snap(false), ts: iso(T0 + 5_000) }); });
    view.rerender(<Row addOnly={false} />);
    expect(screen.queryByTestId('house-add-only-office')).toBeNull();
    expect(intents.view('office', 'toggle:addOnly').state).toBe('idle');
  });

  it('a refused Turn off brings the notice back', async () => {
    render(<Row addOnly />);
    fireEvent.click(screen.getByTestId('house-add-only-off-office'));
    expect(screen.queryByTestId('house-add-only-office')).toBeNull();
    await act(async () => { ackRouter.resolve({ commandId: 'cmd-1', ok: false, error: 'DENIED' }); });
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByTestId('house-add-only-office')).toBeInTheDocument();
  });
});

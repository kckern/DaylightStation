// The Play on… row's volume (RowVolume) reads the screen's volume intent
// (peek/intent.js, CONTROL_SPECS.volume): only a report within ±2, or a newer
// intent, replaces the shown level, and a failure is said in words (M3).
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';

vi.mock("../logging/mediaLog.js", () => {
  const stub = new Proxy({}, { get: (t, k) => (t[k] ??= vi.fn()) });
  return { default: stub, mediaLog: stub };
});

import { RowVolume } from "./DispatchTargetPicker.jsx";
import { PeekContext } from "../peek/PeekContext.js";
import { createFleetStore } from "../fleet/fleetStore.js";
import { createAckRouter } from "../peek/ackRouter.js";
import { createIntentStore } from "../peek/intent.js";
import { createRemoteSessionController } from "../peek/RemoteSessionController.js";

const T0 = Date.parse('2026-12-02T12:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const snapAt = (volume) => ({ sessionId: 's1', state: 'playing', currentItem: { contentId: 'plex:1' }, config: { volume } });

let fleetStore; let ackRouter; let intents; let ctl; let http; let n;
const levels = () => http.mock.calls.filter(([path]) => path.endsWith('/volume')).map(([, body]) => body.level);

function Row({ volume }) {
  return (
    <MantineProvider>
      <PeekContext.Provider value={{ getController: () => ctl, intents }}>
        <RowVolume deviceId="office" name="Office" volume={volume} />
      </PeekContext.Provider>
    </MantineProvider>
  );
}
const shown = () => screen.getByTestId('picker-volume-value-office').textContent;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  fleetStore = createFleetStore();
  ackRouter = createAckRouter();
  http = vi.fn(async () => ({ ok: true }));
  n = 0;
  intents = createIntentStore({ fleetStore, nameOf: () => 'Office' });
  ctl = createRemoteSessionController({ deviceId: 'office', fleetStore, ackRouter, http, randomUuid: () => `cmd-${++n}`, intentStore: intents });
  fleetStore.receive({ deviceId: 'office', snapshot: snapAt(50), ts: iso(T0 - 1000) });
});

afterEach(() => {
  ctl.destroy();
  intents.destroy();
  vi.useRealTimers();
});

describe('RowVolume on the intent store', () => {
  it('a stale report for the previous step does not overwrite the shown value', async () => {
    const { rerender } = render(<Row volume={50} />);
    fireEvent.click(screen.getByTestId('picker-volume-up-office'));
    expect(shown()).toBe('55%');
    await act(async () => { ackRouter.resolve({ commandId: 'cmd-1', ok: true, appliedAt: iso(T0 + 5) }); });
    fireEvent.click(screen.getByTestId('picker-volume-up-office'));
    expect(shown()).toBe('60%');
    await act(async () => { ackRouter.resolve({ commandId: 'cmd-2', ok: true, appliedAt: iso(T0 + 10) }); });
    // The report for the first step lands now: the row stays on the newest.
    act(() => { fleetStore.receive({ deviceId: 'office', snapshot: snapAt(55), ts: iso(T0 + 20) }); });
    rerender(<Row volume={55} />);
    expect(shown()).toBe('60%');
    expect(levels()).toEqual([55, 60]);
    // The screen at the asked level closes it.
    act(() => { fleetStore.receive({ deviceId: 'office', snapshot: snapAt(60), ts: iso(T0 + 40) }); });
    rerender(<Row volume={60} />);
    expect(intents.view('office', 'volume')).toMatchObject({ state: 'idle', showIntent: false });
    expect(shown()).toBe('60%');
  });

  it('a pending step is announced, naming the screen and the level', async () => {
    render(<Row volume={50} />);
    fireEvent.click(screen.getByTestId('picker-volume-up-office'));
    await act(async () => { vi.advanceTimersByTime(400); });
    expect(screen.getByTestId('picker-volume-cue-office')).toHaveTextContent("Setting Office's volume to 55%…");
    expect(screen.getByTestId('picker-volume-cue-office')).toHaveClass('media-sr-only');
  });

  it('a refused step says "Office\'s volume didn\'t change" and shows the actual', async () => {
    render(<Row volume={50} />);
    fireEvent.click(screen.getByTestId('picker-volume-down-office'));
    expect(shown()).toBe('45%');
    await act(async () => { ackRouter.resolve({ commandId: 'cmd-1', ok: false, error: 'DENIED' }); });
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByTestId('picker-volume-words-office')).toHaveTextContent("Office's volume didn't change");
    expect(shown()).toBe('50%');
  });
});

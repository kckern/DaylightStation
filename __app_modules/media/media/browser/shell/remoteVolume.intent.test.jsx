// A screen's volume runs on the per-device intent store (peek/intent.js,
// CONTROL_SPECS.volume): the asked level shows until the screen reports it
// within ±2, steps count from the asked level, and a drag on the slider is
// one gesture whose thumb never jumps back under the finger (Review Focus 5).
//
// Real fleet store, ack router, intent store and RemoteSessionController;
// only the HTTP is stubbed.
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render as rtlRender, screen, fireEvent } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';

vi.mock("../logging/mediaLog.js", () => {
  const stub = new Proxy({}, { get: (t, k) => (t[k] ??= vi.fn()) });
  return { default: stub, mediaLog: stub };
});

import { TransportBar } from "./TransportBar.jsx";
import { PeekContext } from "../peek/PeekContext.js";
import { createFleetStore } from "../fleet/fleetStore.js";
import { createAckRouter } from "../peek/ackRouter.js";
import { createIntentStore } from "../peek/intent.js";
import { createRemoteSessionController } from "../peek/RemoteSessionController.js";

const T0 = Date.parse('2026-12-02T12:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const ITEM = { contentId: 'plex:1', title: 'Bluey', duration: 600 };
const snapAt = (volume) => ({ sessionId: 's1', state: 'playing', position: 10, currentItem: ITEM, config: { volume, playbackRate: 1 } });

function withPointer(coarse) {
  const original = window.matchMedia;
  window.matchMedia = (query) => ({ matches: coarse && query.includes('coarse'), media: query, addEventListener() {}, removeEventListener() {} });
  return () => { window.matchMedia = original; };
}

let fleetStore; let ackRouter; let intents; let ctl; let http; let n; let restorePointer; let controller;

const levels = () => http.mock.calls.filter(([path]) => path.endsWith('/volume')).map(([, body]) => body.level);
const report = (volume, at) => act(() => { fleetStore.receive({ deviceId: 'office', snapshot: snapAt(volume), ts: iso(at) }); });
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

function Bar() {
  const peek = { getController: (id) => (id === 'office' ? controller : null), intents };
  return (
    <MantineProvider>
      <PeekContext.Provider value={peek}><TransportBar target={{ deviceId: 'office' }} /></PeekContext.Provider>
    </MantineProvider>
  );
}

function setup({ coarse }) {
  restorePointer = withPointer(coarse);
  fleetStore = createFleetStore();
  ackRouter = createAckRouter();
  http = vi.fn(async () => ({ ok: true }));
  n = 0;
  intents = createIntentStore({ fleetStore, nameOf: (id) => (id === 'office' ? 'Office' : id) });
  ctl = createRemoteSessionController({ deviceId: 'office', fleetStore, ackRouter, http, randomUuid: () => `cmd-${++n}`, intentStore: intents });
  controller = ctl;
  fleetStore.receive({ deviceId: 'office', snapshot: snapAt(40), ts: iso(T0 - 1000) });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});

afterEach(() => {
  ctl?.destroy();
  intents?.destroy();
  restorePointer?.();
  vi.useRealTimers();
});

describe('volume steps (touch) count from the asked level (M2)', () => {
  beforeEach(() => setup({ coarse: true }));

  it('three − taps from 40 send 30, 20, 10', async () => {
    rtlRender(<Bar />);
    const down = () => screen.getByRole('button', { name: 'Decrease volume' });
    // The screen never reports in between: the old code stepped from the
    // snapshot and sent 30, 30, 30.
    fireEvent.click(down());
    expect(screen.getByTestId('np-volume-level')).toHaveTextContent('30%');
    await act(async () => { ackRouter.resolve({ commandId: 'cmd-1', ok: true, appliedAt: iso(T0 + 5) }); });
    fireEvent.click(down());
    expect(screen.getByTestId('np-volume-level')).toHaveTextContent('20%');
    await act(async () => { ackRouter.resolve({ commandId: 'cmd-2', ok: true, appliedAt: iso(T0 + 10) }); });
    fireEvent.click(down());
    expect(screen.getByTestId('np-volume-level')).toHaveTextContent('10%');
    await flush();
    expect(levels()).toEqual([30, 20, 10]);
  });

  it('fast taps with one in flight: the level shows the newest, only the newest queued is sent (Ser)', async () => {
    rtlRender(<Bar />);
    const down = () => screen.getByRole('button', { name: 'Decrease volume' });
    fireEvent.click(down());
    fireEvent.click(down());
    fireEvent.click(down());
    expect(screen.getByTestId('np-volume-level')).toHaveTextContent('10%');
    // Never disabled while pending: a press opens a newer intent.
    expect(down()).toBeEnabled();
    expect(levels()).toEqual([30]);
    await act(async () => { ackRouter.resolve({ commandId: 'cmd-1', ok: true, appliedAt: iso(T0 + 5) }); });
    await flush();
    expect(levels()).toEqual([30, 10]);
  });

  it('a refused volume shows "Office\'s volume didn\'t change" and the actual', async () => {
    rtlRender(<Bar />);
    fireEvent.click(screen.getByRole('button', { name: 'Decrease volume' }));
    expect(screen.getByTestId('np-volume-level')).toHaveTextContent('30%');
    await act(async () => { ackRouter.resolve({ commandId: 'cmd-1', ok: false, error: 'DENIED' }); });
    await flush();
    expect(screen.getByTestId('np-volume-words')).toHaveTextContent("Office's volume didn't change");
    expect(screen.getByTestId('np-volume-level')).toHaveTextContent('40%');
    // The intent's words say it; the generic failure line stays out of the way.
    expect(screen.queryByTestId('np-command-feedback')).toBeNull();
  });

  it('a pending step is announced, naming the screen and the level', async () => {
    rtlRender(<Bar />);
    fireEvent.click(screen.getByRole('button', { name: 'Increase volume' }));
    await act(async () => { vi.advanceTimersByTime(400); });
    expect(screen.getByTestId('np-volume-cue')).toHaveTextContent("Setting Office's volume to 50%…");
    expect(screen.getByTestId('np-volume')).toHaveAttribute('data-intent', 'pending');
  });

  it('a report stamped before the command, arriving after the ack, does not close or contradict it (Review Focus 3)', async () => {
    rtlRender(<Bar />);
    fireEvent.click(screen.getByRole('button', { name: 'Decrease volume' }));
    await act(async () => { ackRouter.resolve({ commandId: 'cmd-1', ok: true, appliedAt: iso(T0 + 500) }); });
    // The heartbeat in flight when the command landed: stamped before appliedAt.
    act(() => { vi.advanceTimersByTime(4_500); });
    report(40, T0 + 400);
    expect(screen.getByTestId('np-volume-level')).toHaveTextContent('30%');
    expect(screen.queryByTestId('np-volume-words')).toBeNull();
    // A fresh report within ±2 closes it.
    report(31, T0 + 5_000);
    expect(intents.view('office', 'volume')).toMatchObject({ state: 'idle', showIntent: false });
    expect(screen.getByTestId('np-volume-level')).toHaveTextContent('31%');
  });
});

describe('a drag on the volume slider (M1, Review Focus 5)', () => {
  let sent;
  beforeEach(() => {
    setup({ coarse: false });
    sent = [];
    // Record each send and when it went out; the real controller still sends it.
    controller = {
      ...ctl,
      config: {
        ...ctl.config,
        setVolume: (level) => { sent.push({ level, at: Date.now() }); return ctl.config.setVolume(level); },
      },
    };
  });

  it('a release then unmount within 150 ms still sends the last dragged level', async () => {
    const { unmount } = rtlRender(<Bar />);
    const slider = screen.getByRole('slider', { name: 'Volume' });
    fireEvent.pointerDown(slider);
    fireEvent.change(slider, { target: { value: '50' } });
    await act(async () => { vi.advanceTimersByTime(30); });
    fireEvent.change(slider, { target: { value: '70' } });
    fireEvent.pointerUp(slider);
    unmount();
    expect(sent.map((s) => s.level)).toEqual([50, 70]);
    expect(intents.view('office', 'volume')).toMatchObject({ showIntent: true, value: 70 });
  });

  it('sends at most one command per 150 ms; the thumb shows the drag value throughout, then the intent until confirmed', async () => {
    rtlRender(<Bar />);
    const slider = () => screen.getByRole('slider', { name: 'Volume' });
    const drag = async (value, ms) => {
      fireEvent.change(slider(), { target: { value: String(value) } });
      expect(slider()).toHaveValue(String(value));
      await act(async () => { vi.advanceTimersByTime(ms); });
    };

    fireEvent.pointerDown(slider());
    for (const [value, ms] of [[45, 30], [50, 30], [55, 30], [60, 30], [65, 30], [70, 30], [75, 30], [80, 30]]) {
      await drag(value, ms);
      // The thumb is the finger's, whatever the intent or a heartbeat says.
      expect(slider()).toHaveValue(String(value));
    }
    // A heartbeat at the old level mid-drag does not move the thumb.
    report(40, T0 + 200);
    expect(slider()).toHaveValue('80');
    fireEvent.change(slider(), { target: { value: '90' } });
    fireEvent.pointerUp(slider());
    // Released, the final value is not yet sent (within 150 ms of the last
    // send): the thumb stays on it rather than jumping back.
    expect(slider()).toHaveValue('90');
    await act(async () => { vi.advanceTimersByTime(200); });

    const levelsSent = sent.map((s) => s.level);
    expect(levelsSent[0]).toBe(45);
    expect(levelsSent[levelsSent.length - 1]).toBe(90);
    for (let i = 1; i < sent.length; i += 1) expect(sent[i].at - sent[i - 1].at).toBeGreaterThanOrEqual(150);
    expect(sent.length).toBeLessThanOrEqual(3);
    // One logical drag: each send superseded the last; the intent is the final value.
    expect(intents.view('office', 'volume')).toMatchObject({ showIntent: true, value: 90 });
    expect(slider()).toHaveValue('90');

    // Until the screen confirms, the thumb is the intent, not the old report.
    report(40, T0 + 300);
    expect(slider()).toHaveValue('90');
    for (let i = 1; i <= sent.length; i += 1) {
      await act(async () => { ackRouter.resolve({ commandId: `cmd-${i}`, ok: true, appliedAt: iso(T0 + 400) }); });
      await flush();
    }
    report(89, T0 + 2_000);
    expect(intents.view('office', 'volume')).toMatchObject({ state: 'idle', showIntent: false });
    expect(slider()).toHaveValue('89');
  });
});

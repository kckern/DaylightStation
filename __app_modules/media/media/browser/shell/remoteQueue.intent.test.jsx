// Queue order edits on a screen — Move up / Move down, Remove and Clear — run
// on the per-device intent store (peek/intent.js, CONTROL_SPECS.queue): the
// new order shows at once, a second move steps from it, and only the screen's
// report of that order closes it; a refusal puts the rows back with words
// (M19, M20).
//
// Real fleet store, ack router, intent store and RemoteSessionController;
// only the HTTP and the surroundings are stubbed.
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';

vi.mock("../logging/mediaLog.js", () => {
  const stub = new Proxy({}, { get: (t, k) => (t[k] ??= vi.fn()) });
  return { default: stub, mediaLog: stub };
});
const nav = { push: vi.fn(), view: 'home', params: {} };
vi.mock("./NavProvider.jsx", () => ({ useNav: () => nav }));
const world = { store: null, devices: [] };
vi.mock("../fleet/useFleetContext.js", () => ({
  useFleetContext: () => ({ store: world.store, devices: world.devices, loading: false, error: null, connected: true, refresh: () => {} }),
}));
vi.mock("../cast/useCastTarget.js", () => ({ useCastTarget: () => ({ targetIds: [] }) }));
vi.mock("../household/PlayedEarlier.jsx", () => ({ PlayedEarlier: () => null }));
vi.mock("../net/ws.js", () => ({ subscribeTopicKind: () => () => {}, parseDeviceTopic: () => null }));

import { createFleetStore } from "../fleet/fleetStore.js";
import { FleetContext } from "../fleet/FleetProvider.jsx";
import { createAckRouter } from "../peek/ackRouter.js";
import { createIntentStore } from "../peek/intent.js";
import { createRemoteSessionController } from "../peek/RemoteSessionController.js";
import { PeekContext } from "../peek/PeekContext.js";
import { DispatchContext } from "../cast/DispatchProvider.jsx";
import { QueuePanel } from "./QueuePanel.jsx";

const T0 = Date.parse('2026-12-02T12:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const TITLES = ['One', 'Two', 'Three', 'Four', 'Five'];
const ITEMS = TITLES.map((title, i) => ({ queueItemId: `q${i + 1}`, contentId: `plex:${i + 1}`, title }));
const byIds = (...ids) => ids.map((id) => ITEMS.find((it) => it.queueItemId === id));

// The shape a real screen publishes (playerSessionBridge): currentItem
// carries no queueItemId; the queue is `{ items, currentIndex, upNextCount }`.
const snap = ({ index = 0, items = ITEMS } = {}) => ({
  sessionId: 's1', state: 'playing', position: 30,
  currentItem: (({ queueItemId: _id, ...rest }) => rest)({ ...items[index], duration: 600 }),
  queue: { items, currentIndex: index, upNextCount: 0 },
  config: { shuffle: false, repeat: 'off', volume: 50, playbackRate: 1 },
  controls: {
    addOnly: false, endOfQueue: 'stop', endOfQueueModes: ['stop'], stopAfterCurrent: false,
    sleepTimer: null, sleepResume: null, countdown: null, endOfQueueStatus: null, notes: [],
  },
});

let ctl; let intents; let ackRouter; let http; let n; let outcomes;

const report = (parts, at) => act(() => { world.store.receive({ deviceId: 'office', snapshot: snap(parts), ts: iso(at) }); });
const ack = (id, at, ok = true) => act(async () => { ackRouter.resolve({ commandId: id, ok, ...(ok ? { appliedAt: iso(at) } : { error: 'DENIED' }) }); });
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
const calls = (suffix) => http.mock.calls.filter(([path]) => path.endsWith(suffix)).map(([, body]) => body);
const rowIds = () => [...document.querySelectorAll('li[data-testid^="queue-item-"]')]
  .map((li) => li.getAttribute('data-testid').slice('queue-item-'.length));
const press = (verb, id) => {
  fireEvent.click(screen.getByTestId(`queue-menu-${id}`));
  fireEvent.click(screen.getByTestId(`queue-${verb}-${id}`));
};

function Providers({ children }) {
  const peek = { getController: (id) => (id === 'office' ? ctl : null), intents, lastSteeredId: 'office', enterPeek() {}, exitPeek() {} };
  return (
    <MantineProvider>
      <DispatchContext.Provider value={outcomes}>
        <FleetContext.Provider value={{ store: world.store, devices: world.devices, identity: {} }}>
          <PeekContext.Provider value={peek}>{children}</PeekContext.Provider>
        </FleetContext.Provider>
      </DispatchContext.Provider>
    </MantineProvider>
  );
}
const renderQueue = () => render(<Providers><QueuePanel target={{ deviceId: 'office' }} /></Providers>);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  world.store = createFleetStore();
  world.devices = [{ id: 'office', name: 'Office' }];
  ackRouter = createAckRouter();
  http = vi.fn(async () => ({ ok: true }));
  n = 0;
  outcomes = { recordLocal: vi.fn(() => 'a1'), resolveLocal: vi.fn() };
  intents = createIntentStore({ fleetStore: world.store, nameOf: (id) => world.devices.find((d) => d.id === id)?.name ?? id });
  ctl = createRemoteSessionController({ deviceId: 'office', fleetStore: world.store, ackRouter, http, randomUuid: () => `cmd-${++n}`, intentStore: intents });
  world.store.receive({ deviceId: 'office', snapshot: snap(), ts: iso(T0 - 1000) });
});

afterEach(() => {
  ctl.destroy();
  intents.destroy();
  vi.useRealTimers();
});

describe('Move up / Move down (M19)', () => {
  it('Move down twice moves the row two places', async () => {
    renderQueue();
    expect(rowIds()).toEqual(['q1', 'q2', 'q3', 'q4', 'q5']);
    press('movedown', 'q2');
    // Before the screen says anything.
    expect(rowIds()).toEqual(['q1', 'q3', 'q2', 'q4', 'q5']);
    expect(screen.getByTestId('queue-item-q2')).toHaveAttribute('data-intent', 'sent');
    // The second move computes from the shown order: q2 now sits above q4,
    // so it swaps with q4, not back with q3.
    press('movedown', 'q2');
    expect(rowIds()).toEqual(['q1', 'q3', 'q4', 'q2', 'q5']);
    await flush();
    // Both edits go out: every move counts.
    expect(calls('/queue/reorder')).toEqual([
      expect.objectContaining({ from: 'q2', to: 'q3' }),
      expect.objectContaining({ from: 'q2', to: 'q4' }),
    ]);

    // A report of the first move only (after both acks) neither closes it nor
    // puts the rows back.
    await ack('cmd-1', T0 + 100);
    await ack('cmd-2', T0 + 200);
    await report({ items: byIds('q1', 'q3', 'q2', 'q4', 'q5') }, T0 + 300);
    expect(rowIds()).toEqual(['q1', 'q3', 'q4', 'q2', 'q5']);
    expect(intents.view('office', 'queue').showIntent).toBe(true);
    // The screen's order arrives: closed, and the rows stay put.
    await report({ items: byIds('q1', 'q3', 'q4', 'q2', 'q5') }, T0 + 600);
    expect(intents.view('office', 'queue').state).toBe('idle');
    expect(rowIds()).toEqual(['q1', 'q3', 'q4', 'q2', 'q5']);
    expect(screen.queryByTestId('queue-edit-words')).toBeNull();
  });

  it('a report stamped before the move does not put the rows back', async () => {
    renderQueue();
    press('moveup', 'q3');
    expect(rowIds()).toEqual(['q1', 'q3', 'q2', 'q4', 'q5']);
    await ack('cmd-1', T0 + 500);
    // The heartbeat in flight, stamped before the screen took it.
    await report({}, T0 + 400);
    expect(rowIds()).toEqual(['q1', 'q3', 'q2', 'q4', 'q5']);
    expect(intents.view('office', 'queue').showIntent).toBe(true);
  });

  it('a refused move puts the rows back with words', async () => {
    renderQueue();
    press('movedown', 'q2');
    expect(rowIds()).toEqual(['q1', 'q3', 'q2', 'q4', 'q5']);
    await flush();
    await ack('cmd-1', T0 + 5, false);
    await flush();
    expect(rowIds()).toEqual(['q1', 'q2', 'q3', 'q4', 'q5']);
    expect(screen.getByTestId('queue-edit-words')).toHaveTextContent("Office didn't take that change");
  });

  it('a screen that never reports the order contradicts after the ack, with words', async () => {
    renderQueue();
    press('movedown', 'q1');
    await ack('cmd-1', T0 + 100);
    await act(async () => { vi.advanceTimersByTime(4500); });
    await report({}, T0 + 4700);
    expect(rowIds()).toEqual(['q1', 'q2', 'q3', 'q4', 'q5']);
    expect(screen.getByTestId('queue-edit-words')).toHaveTextContent("Office didn't take that change");
  });
});

describe('Remove and Clear (M20)', () => {
  it('Remove hides the row at once; the toast still offers Undo', async () => {
    renderQueue();
    press('remove', 'q3');
    expect(rowIds()).toEqual(['q1', 'q2', 'q4', 'q5']);
    expect(screen.getByText('4 items')).toBeInTheDocument();
    // The edit still reports through the one outcome system, with its Undo.
    expect(outcomes.recordLocal).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'remove',
      command: expect.objectContaining({ kind: 'remove', queueItemId: 'q3' }),
      item: expect.objectContaining({ title: 'Three' }),
      undo: expect.objectContaining({ run: expect.any(Function) }),
    }));
    await flush();
    expect(calls('/queue/item-action')).toEqual([expect.objectContaining({ kind: 'remove', queueItemId: 'q3' })]);
    await ack('cmd-1', T0 + 100);
    await flush();
    expect(outcomes.resolveLocal).toHaveBeenCalledWith('a1', { phase: 'confirmed' });
    // Confirmed on the ack, and the row stays hidden until the screen's report.
    expect(rowIds()).toEqual(['q1', 'q2', 'q4', 'q5']);
    await report({ items: byIds('q1', 'q2', 'q4', 'q5') }, T0 + 300);
    expect(intents.view('office', 'queue').state).toBe('idle');
    expect(rowIds()).toEqual(['q1', 'q2', 'q4', 'q5']);
  });

  it('a second Remove targets a row still shown; Undo of the newest brings only its row back', async () => {
    renderQueue();
    press('remove', 'q3');
    press('remove', 'q4');
    expect(rowIds()).toEqual(['q1', 'q2', 'q5']);
    await flush();
    expect(calls('/queue/item-action').map((b) => b.queueItemId)).toEqual(['q3', 'q4']);
    // Undo of the newest edit is the newest intent: its row is back at once,
    // the older Remove still holds.
    const { undo } = outcomes.recordLocal.mock.calls[1][0];
    await act(async () => { undo.run(undo.operationId).catch(() => {}); });
    expect(rowIds()).toEqual(['q1', 'q2', 'q4', 'q5']);
    expect(screen.getByTestId('queue-item-q4')).toHaveAttribute('data-intent', 'sent');
    await flush();
    expect(calls('/queue/undo')).toEqual([expect.objectContaining({ operationId: undo.operationId })]);
    await ack('cmd-1', T0 + 50);
    await ack('cmd-2', T0 + 60);
    await ack('cmd-3', T0 + 100);
    await report({ items: byIds('q1', 'q2', 'q4', 'q5') }, T0 + 300);
    expect(intents.view('office', 'queue').state).toBe('idle');
    expect(screen.queryByTestId('queue-edit-words')).toBeNull();
  });

  it('Undo of an older Remove shows its row back and keeps the newer Remove, closing with no words', async () => {
    renderQueue();
    press('remove', 'q3');
    press('remove', 'q4');
    await flush();
    const { undo } = outcomes.recordLocal.mock.calls[0][0];
    await act(async () => { undo.run(undo.operationId).catch(() => {}); });
    // At once: q3 back in its place, q4 still gone (no flicker of q4).
    expect(rowIds()).toEqual(['q1', 'q2', 'q3', 'q5']);
    await flush();
    await ack('cmd-1', T0 + 50);
    await ack('cmd-2', T0 + 60);
    await ack('cmd-3', T0 + 100);
    // The screen's report of that order closes it, and no words show after.
    await report({ items: byIds('q1', 'q2', 'q3', 'q5') }, T0 + 300);
    expect(intents.view('office', 'queue').state).toBe('idle');
    await act(async () => { vi.advanceTimersByTime(5000); });
    expect(screen.queryByTestId('queue-edit-words')).toBeNull();
    expect(rowIds()).toEqual(['q1', 'q2', 'q3', 'q5']);
  });

  it('an Undo the screen refuses (a newer edit already applied) puts its order back with words', async () => {
    renderQueue();
    press('remove', 'q3');
    press('remove', 'q4');
    await flush();
    await ack('cmd-1', T0 + 50);
    await ack('cmd-2', T0 + 60);
    const { undo } = outcomes.recordLocal.mock.calls[0][0];
    let result;
    await act(async () => { result = undo.run(undo.operationId).catch((e) => e); });
    expect(rowIds()).toEqual(['q1', 'q2', 'q3', 'q5']);
    await flush();
    await ack('cmd-3', T0 + 100, false);
    await flush();
    // The Undo's own caller still sees the refusal.
    expect(await result).toBeInstanceOf(Error);
    await report({ items: byIds('q1', 'q2', 'q5') }, T0 + 300);
    expect(rowIds()).toEqual(['q1', 'q2', 'q5']);
    expect(screen.getByTestId('queue-edit-words')).toHaveTextContent("Office didn't take that change");
  });

  it('after a refused Undo of the older Remove, an Undo of the newer closes with no words', async () => {
    renderQueue();
    press('remove', 'q3');
    press('remove', 'q4');
    await flush();
    await ack('cmd-1', T0 + 50);
    await ack('cmd-2', T0 + 60);
    await report({ items: byIds('q1', 'q2', 'q5') }, T0 + 80);
    const older = outcomes.recordLocal.mock.calls[0][0].undo;
    await act(async () => { older.run(older.operationId).catch(() => {}); });
    await flush();
    await ack('cmd-3', T0 + 100, false);
    await flush();
    await report({ items: byIds('q1', 'q2', 'q5') }, T0 + 200);
    // The refusal leaves the record of what each edit stepped from untouched,
    // so the newer Undo shows only its own row back.
    const newer = outcomes.recordLocal.mock.calls[1][0].undo;
    await act(async () => { newer.run(newer.operationId).catch(() => {}); });
    expect(rowIds()).toEqual(['q1', 'q2', 'q4', 'q5']);
    await flush();
    await ack('cmd-4', T0 + 300);
    await report({ items: byIds('q1', 'q2', 'q4', 'q5') }, T0 + 400);
    expect(intents.view('office', 'queue').state).toBe('idle');
    expect(screen.queryByTestId('queue-edit-words')).toBeNull();
    expect(rowIds()).toEqual(['q1', 'q2', 'q4', 'q5']);
  });

  it('a refused Remove puts the row back with words', async () => {
    renderQueue();
    press('remove', 'q3');
    await flush();
    await ack('cmd-1', T0 + 5, false);
    await flush();
    expect(rowIds()).toEqual(['q1', 'q2', 'q3', 'q4', 'q5']);
    expect(screen.getByTestId('queue-edit-words')).toHaveTextContent("Office didn't take that change");
  });

  it("Clear empties the list at once and closes on the screen's empty queue", async () => {
    renderQueue();
    fireEvent.click(screen.getByTestId('queue-clear'));
    expect(rowIds()).toEqual([]);
    await flush();
    expect(calls('/queue/item-action')).toEqual([expect.objectContaining({ kind: 'clear' })]);
    await ack('cmd-1', T0 + 100);
    await act(() => {
      world.store.receive({ deviceId: 'office', snapshot: { ...snap(), queue: { items: [], currentIndex: -1, upNextCount: 0 } }, ts: iso(T0 + 300) });
    });
    expect(intents.view('office', 'queue').state).toBe('idle');
  });
});

describe('Edits around the queue intent', () => {
  it('an Add from this phone during an open edit does not end in false words', async () => {
    renderQueue();
    press('movedown', 'q1');
    await flush();
    ctl.queue.playNext({ contentId: 'plex:9', title: 'Nine' }).catch(() => {});
    // The insertion is newer than the move: the move's order is no longer asked for.
    expect(intents.view('office', 'queue').showIntent).toBe(false);
    await ack('cmd-1', T0 + 100);
    await act(async () => { vi.advanceTimersByTime(4500); });
    await report({ items: [...byIds('q2', 'q1'), { queueItemId: 'q9', contentId: 'plex:9', title: 'Nine' }, ...byIds('q3', 'q4', 'q5')] }, T0 + 4700);
    expect(screen.queryByTestId('queue-edit-words')).toBeNull();
  });

  it('Now follows the screen when it advances during an open edit', async () => {
    renderQueue();
    press('movedown', 'q4');
    expect(rowIds()).toEqual(['q1', 'q2', 'q3', 'q5', 'q4']);
    await ack('cmd-1', T0 + 100);
    // The screen moves on to Two before it reports the move.
    await report({ index: 1 }, T0 + 300);
    expect(intents.view('office', 'queue').showIntent).toBe(true);
    expect(screen.getByTestId('queue-item-q2')).toHaveAttribute('aria-current', 'true');
    // One already played folds into "1 played", as it would without the edit.
    expect(screen.queryByTestId('queue-item-q1')).toBeNull();
    expect(screen.getByTestId('queue-earlier')).toHaveTextContent('1 played');
    expect(rowIds()).toEqual(['q2', 'q3', 'q5', 'q4']);
  });
});

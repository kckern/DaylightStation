/**
 * WebSocketEventBus — the broadcast log line names the event and learner,
 * so the log store can say which pushes reached the tablets, not just how
 * many went out on a topic.
 */
import { describe, it, expect, vi } from 'vitest';
import { WebSocketEventBus } from '#adapters/eventbus/WebSocketEventBus.mjs';

function makeBus() {
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const bus = new WebSocketEventBus({ logger });
  bus._testSetServerAttached();
  return { bus, logger };
}

const broadcastLine = (logger) => logger.info.mock.calls.find(([event]) => event === 'eventbus.broadcast')?.[1];

describe('WebSocketEventBus — broadcast log line', () => {
  it('logs the event name and learner of each broadcast', () => {
    const { bus, logger } = makeBus();
    bus.broadcast('school', { event: 'story-read', learnerId: 'kid' });
    expect(broadcastLine(logger)).toMatchObject({ topic: 'school', event: 'story-read', learnerId: 'kid' });
  });

  it('names an envelope by its kind, and leaves both null when the payload has neither', () => {
    const { bus, logger } = makeBus();
    bus.broadcast('state-gates', { kind: 'GateStateChanged' });
    expect(broadcastLine(logger)).toMatchObject({ topic: 'state-gates', event: 'GateStateChanged', learnerId: null });
  });
});

describe('broadcastLogWindow — stream topics are counted, not lined', async () => {
  const { createBroadcastLogWindow } = await import('#adapters/eventbus/broadcastLogWindow.mjs');

  function makeWindow() {
    let now = 0;
    const logger = { info: vi.fn() };
    const win = createBroadcastLogWindow({ logger, clock: () => now, windowMs: 60_000, linesPerTopic: 2 });
    return { win, logger, advance: (ms) => { now += ms; } };
  }
  const lines = (logger, name) => logger.info.mock.calls.filter(([e]) => e === name).map(([, d]) => d);

  it('never lines a stream topic, and summarizes it once the window closes', () => {
    const { win, logger, advance } = makeWindow();
    for (let i = 0; i < 50; i++) win.record({ topic: 'pressure-mat', sentCount: i % 10 ? 2 : 0, clientCount: 4 });
    expect(lines(logger, 'eventbus.broadcast')).toHaveLength(0);
    advance(60_000);
    win.flushIfDue();
    expect(lines(logger, 'eventbus.window')).toEqual([
      expect.objectContaining({ topics: { 'pressure-mat': { count: 50, sent: 90, unheard: 5 } } }),
    ]);
  });

  it('lines a low-rate topic up to its budget, and summarizes only past it', () => {
    const { win, logger, advance } = makeWindow();
    win.record({ topic: 'school', sentCount: 1, clientCount: 1, event: 'a' });
    advance(60_000);
    win.flushIfDue();
    expect(lines(logger, 'eventbus.broadcast')).toHaveLength(1);
    expect(lines(logger, 'eventbus.window')).toHaveLength(0);
    for (let i = 0; i < 5; i++) win.record({ topic: 'school', sentCount: 1, clientCount: 1 });
    expect(lines(logger, 'eventbus.broadcast')).toHaveLength(3);
    win.flush();
    expect(lines(logger, 'eventbus.window')[0].topics.school).toEqual({ count: 5, sent: 5, unheard: 0 });
  });
});

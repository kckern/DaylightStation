// @vitest-environment daylight-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// A stand-in for the shared WebSocketService: `open` decides whether send()
// writes now (true) or queues for the reconnect (false); `setStatus` plays the
// service's status listeners the way its onclose / onopen do.
const socket = vi.hoisted(() => ({ open: true, written: [], queued: [], listeners: new Set() }));
vi.mock('../../services/WebSocketService.js', () => ({
  wsService: {
    connect: () => {},
    send: (payload) => {
      if (socket.open) { socket.written.push(payload); return true; }
      socket.queued.push(payload);
      return false;
    },
    onStatusChange: (listener) => {
      socket.listeners.add(listener);
      listener({ connected: socket.open, connecting: false });
      return () => socket.listeners.delete(listener);
    },
  },
}));

import { createBufferingWebSocketTransport, createWebSocketTransport, REDELIVERY_WINDOW_MS } from './index.js';

const setStatus = (connected) => {
  socket.open = connected;
  for (const listener of socket.listeners) listener({ connected, connecting: !connected });
};
const event = (n) => ({ eid: `e${n}`, ts: new Date().toISOString(), level: 'info', event: `evt-${n}`, data: {}, context: { app: 'media' } });
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const eventsIn = (payloads) => payloads.flatMap((p) => (p.events ? p.events.map((w) => w.event) : [p.event]));

beforeEach(() => {
  socket.open = true; socket.written.length = 0; socket.queued.length = 0; socket.listeners.clear();
});
afterEach(() => { vi.useRealTimers(); });

describe('buffered transport: events written into a socket that died are sent again', () => {
  it('resends what it wrote before the close, marked, behind a marker that counts them', async () => {
    const transport = createBufferingWebSocketTransport({ batchSize: 2, flushInterval: 10 });
    transport.send(event(1)); transport.send(event(2));
    await tick(); await tick();
    expect(eventsIn(socket.written).map((e) => e.eid)).toEqual(['e1', 'e2']);

    setStatus(false);
    const resent = eventsIn(socket.queued);
    expect(resent[0]).toMatchObject({ event: 'logging.transport.redelivered', data: { count: 2, transport: 'ws-buffered' } });
    expect(resent[0].context).toMatchObject({ app: 'media' });
    expect(resent.slice(1).map((e) => [e.eid, e.redelivered])).toEqual([['e1', true], ['e2', true]]);
    expect(socket.written.flatMap((p) => p.events).every((w) => w.event.redelivered === undefined)).toBe(true);
  });

  it('does not resend what is older than the window, nor the same batch twice', async () => {
    vi.useFakeTimers();
    const transport = createBufferingWebSocketTransport({ batchSize: 1, flushInterval: 10 });
    transport.send(event(1));
    await vi.advanceTimersByTimeAsync(REDELIVERY_WINDOW_MS + 1000);
    transport.send(event(2));
    await vi.advanceTimersByTimeAsync(0);
    setStatus(false);
    expect(eventsIn(socket.queued).filter((e) => e.eid).map((e) => e.eid)).toEqual(['e2']);
    socket.queued.length = 0;
    setStatus(true); setStatus(false);
    expect(socket.queued).toEqual([]);
  });

  it('does not resend events that were only queued (the service already holds them)', async () => {
    socket.open = false;
    const transport = createBufferingWebSocketTransport({ batchSize: 1, flushInterval: 10 });
    transport.send(event(1));
    await tick(); await tick();
    const before = socket.queued.length;
    setStatus(true); setStatus(false);
    expect(socket.queued.length).toBe(before);
  });
});

describe('unbuffered transport: same rule', () => {
  it('resends an event written just before the socket died', async () => {
    const transport = createWebSocketTransport({});
    transport.send(event(7));
    await tick(); await tick();
    setStatus(false);
    const resent = eventsIn(socket.queued);
    expect(resent.map((e) => e.event)).toEqual(['logging.transport.redelivered', 'evt-7']);
    expect(resent[1].redelivered).toBe(true);
  });
});

describe('event ids', () => {
  it('every event gets an id, unique within the page', async () => {
    const { newEventId } = await import('./index.js');
    const ids = new Set(Array.from({ length: 500 }, () => newEventId()));
    expect(ids.size).toBe(500);
  });
});

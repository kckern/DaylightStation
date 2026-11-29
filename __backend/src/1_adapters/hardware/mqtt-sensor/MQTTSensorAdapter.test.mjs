/**
 * MQTTSensorAdapter — vibration sensors over MQTT (Zigbee2MQTT payloads).
 *
 * The MQTT client is the faked edge: `mqtt.connect` hands back an EventEmitter
 * that behaves like mqtt.js with `reconnectPeriod: 0`. In particular a refused
 * connection emits `error` (ECONNREFUSED) AND THEN `close` — measured against
 * the real library on 2026-11-29 — which is the sequence the reconnect logic
 * must survive. The clock is faked; the vibration log is written to a temp dir.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const clients = [];
const connect = vi.fn((url, options) => {
  const client = new EventEmitter();
  client.url = url;
  client.options = options;
  client.connected = false;
  client.subscriptions = [];
  client.ended = false;
  client.subscribe = vi.fn((topic, cb) => { client.subscriptions.push(topic); cb?.(client.failSubscribe ? new Error('not authorized') : null); });
  client.end = vi.fn(() => { client.ended = true; client.connected = false; });
  // Helpers a broker would drive.
  client.acceptConnection = () => { client.connected = true; client.emit('connect'); };
  client.refuse = () => {
    client.emit('error', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }));
    client.emit('close');
  };
  client.drop = () => { client.connected = false; client.emit('close'); };
  client.deliver = (topic, payload) => client.emit('message', topic, Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload)));
  clients.push(client);
  return client;
});

vi.mock('mqtt', () => ({ default: { connect: (...a) => connect(...a) } }));

const { MQTTSensorAdapter } = await import('./MQTTSensorAdapter.mjs');

const silentLogger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

const EQUIPMENT = [
  { id: 'bike-a', name: 'Bike A', type: 'bike', sensor: { type: 'vibration', mqtt_topic: 'zigbee2mqtt/bike-a' }, thresholds: { low: 1, medium: 2, high: 3 } },
  { id: 'rower', name: 'Rower', type: 'rower', sensor: { type: 'vibration', mqtt_topic: 'zigbee2mqtt/rower' } },
  { id: 'tv', name: 'TV', type: 'display', sensor: { type: 'power', mqtt_topic: 'zigbee2mqtt/tv-plug' } },
  { id: 'mat', name: 'Mat', type: 'mat' },
];

const lastClient = () => clients[clients.length - 1];

let tmpDir;
beforeEach(() => {
  clients.length = 0;
  connect.mockClear();
  vi.useFakeTimers();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mqtt-sensor-'));
});
afterEach(() => {
  vi.useRealTimers();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function build(config = {}, onMessage = vi.fn()) {
  const adapter = new MQTTSensorAdapter({ host: 'mosquitto', ...config }, { onMessage, logger: silentLogger });
  return { adapter, onMessage };
}

describe('host normalization', () => {
  it.each([
    [{ host: 'mosquitto' }, 'mqtt://mosquitto:1883'],
    [{ host: 'http://mosquitto' }, 'mqtt://mosquitto:1883'],
    [{ host: 'mosquitto:1884' }, 'mqtt://mosquitto:1884'],
    [{ host: 'mqtt://broker.lan:2883' }, 'mqtt://broker.lan:2883'],
    [{ host: 'mqtt://broker.lan:2883', port: 1999 }, 'mqtt://broker.lan:1999'],
    [{ host: '198.51.100.7', port: 1885 }, 'mqtt://198.51.100.7:1885'],
  ])('connects %j to %s', (config, url) => {
    const { adapter } = build(config);
    expect(adapter.init(EQUIPMENT)).toBe(true);
    expect(lastClient().url).toBe(url);
    adapter.close();
  });

  it('connects with the library reconnect disabled, since it owns the backoff', () => {
    const { adapter } = build();
    adapter.init(EQUIPMENT);
    expect(lastClient().options).toMatchObject({ reconnectPeriod: 0 });
    adapter.close();
  });
});

describe('init', () => {
  it('does nothing without a host', () => {
    const { adapter } = build({ host: '' });
    expect(adapter.isConfigured()).toBe(false);
    expect(adapter.init(EQUIPMENT)).toBe(false);
    expect(connect).not.toHaveBeenCalled();
  });

  it('does not connect when no equipment carries a vibration sensor', () => {
    const { adapter } = build();
    expect(adapter.init([EQUIPMENT[2], EQUIPMENT[3]])).toBe(false);
    expect(adapter.init('not-an-array')).toBe(false);
    expect(connect).not.toHaveBeenCalled();
  });

  it('subscribes to every vibration topic, and only those, once connected', () => {
    const { adapter } = build();
    adapter.init(EQUIPMENT);
    expect(adapter.isConnected()).toBe(false);
    lastClient().acceptConnection();
    expect(adapter.isConnected()).toBe(true);
    expect(lastClient().subscriptions.sort()).toEqual(['zigbee2mqtt/bike-a', 'zigbee2mqtt/rower']);
    expect(adapter.getStatus()).toMatchObject({ configured: true, connected: true, sensorCount: 2, reconnectAttempts: 0 });
    adapter.close();
  });
});

describe('message ingest', () => {
  function connected(config) {
    const built = build(config);
    built.adapter.init(EQUIPMENT);
    lastClient().acceptConnection();
    return built;
  }

  it('hands a valid reading to the callback with its equipment and normalized fields', () => {
    const { adapter, onMessage } = connected();
    vi.setSystemTime(new Date('2026-11-29T10:00:00Z'));
    lastClient().deliver('zigbee2mqtt/bike-a', { vibration: true, x_axis: 12, y_axis: -3, battery: 87, linkquality: 120 });
    expect(onMessage).toHaveBeenCalledTimes(1);
    expect(onMessage.mock.calls[0][0]).toEqual({
      topic: 'vibration',
      source: 'mqtt',
      equipmentId: 'bike-a',
      equipmentName: 'Bike A',
      equipmentType: 'bike',
      thresholds: { low: 1, medium: 2, high: 3 },
      timestamp: Date.parse('2026-11-29T10:00:00Z'),
      data: { vibration: true, x_axis: 12, y_axis: -3, z_axis: null, battery: 87, battery_low: false, linkquality: 120 },
    });
    adapter.close();
  });

  it('gives equipment without thresholds the default ones', () => {
    const { adapter, onMessage } = connected();
    lastClient().deliver('zigbee2mqtt/rower', { vibration: false });
    expect(onMessage.mock.calls[0][0].thresholds).toEqual({ low: 5, medium: 15, high: 30 });
    adapter.close();
  });

  it.each([
    ['not json at all'],
    [JSON.stringify({ x_axis: 1 })],                     // no vibration flag
    [JSON.stringify({ vibration: 'yes' })],
    [JSON.stringify({ vibration: true, x_axis: '12' })],
    [JSON.stringify({ vibration: true, battery: 140 })],
    [JSON.stringify({ vibration: true, battery: -1 })],
    ['null'],
    ['42'],
  ])('drops a malformed payload %s', (raw) => {
    const { adapter, onMessage } = connected();
    lastClient().deliver('zigbee2mqtt/bike-a', raw);
    expect(onMessage).not.toHaveBeenCalled();
    adapter.close();
  });

  it('ignores a topic that maps to no vibration sensor', () => {
    const { adapter, onMessage } = connected();
    lastClient().deliver('zigbee2mqtt/tv-plug', { vibration: true });
    expect(onMessage).not.toHaveBeenCalled();
    adapter.close();
  });

  it('throttles each topic separately within the broadcast window', () => {
    const { adapter, onMessage } = connected({ broadcastThrottleMs: 100 });
    const c = lastClient();
    c.deliver('zigbee2mqtt/bike-a', { vibration: true });
    c.deliver('zigbee2mqtt/bike-a', { vibration: true });   // inside the window: dropped
    c.deliver('zigbee2mqtt/rower', { vibration: true });    // other topic: kept
    vi.advanceTimersByTime(100);
    c.deliver('zigbee2mqtt/bike-a', { vibration: false });  // window passed: kept
    expect(onMessage.mock.calls.map((call) => [call[0].equipmentId, call[0].data.vibration]))
      .toEqual([['bike-a', true], ['rower', true], ['bike-a', false]]);
    adapter.close();
  });

  it('keeps ingesting when the callback throws', () => {
    const onMessage = vi.fn(() => { throw new Error('ws down'); });
    const { adapter } = build({ broadcastThrottleMs: 1 }, onMessage);
    adapter.init(EQUIPMENT);
    lastClient().acceptConnection();
    expect(() => lastClient().deliver('zigbee2mqtt/bike-a', { vibration: true })).not.toThrow();
    vi.advanceTimersByTime(5);
    lastClient().deliver('zigbee2mqtt/bike-a', { vibration: true });
    expect(onMessage).toHaveBeenCalledTimes(2);
    adapter.close();
  });

  it('uses a callback set after construction', () => {
    const { adapter } = connected();
    const later = vi.fn();
    adapter.setMessageCallback(later);
    lastClient().deliver('zigbee2mqtt/bike-a', { vibration: true });
    expect(later).toHaveBeenCalledTimes(1);
    adapter.close();
  });

  it('appends every accepted reading to a per-equipment JSONL log', async () => {
    const { adapter } = connected({ logsPath: tmpDir, broadcastThrottleMs: 1 });
    vi.setSystemTime(1_000);
    lastClient().deliver('zigbee2mqtt/bike-a', { vibration: true, x_axis: 4, y_axis: 5, z_axis: 6 });
    vi.setSystemTime(2_000);
    lastClient().deliver('zigbee2mqtt/bike-a', { vibration: false });
    lastClient().deliver('zigbee2mqtt/bike-a', 'garbage');
    vi.useRealTimers();
    // close() ends the stream; wait for it to flush.
    const file = path.join(tmpDir, 'vibration', 'bike-a.jsonl');
    adapter.close();
    await new Promise((resolve) => setTimeout(resolve, 50));
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(lines).toEqual([
      { ts: 1_000, id: 'bike-a', x: 4, y: 5, z: 6, v: true },
      { ts: 2_000, id: 'bike-a', x: 0, y: 0, z: 0, v: false },
    ]);
  });
});

describe('reconnect', () => {
  it('schedules ONE reconnect per refused connection, even though mqtt.js reports it twice', () => {
    const { adapter } = build({ reconnectIntervalMs: 1000 });
    adapter.init(EQUIPMENT);
    lastClient().refuse(); // error(ECONNREFUSED) + close
    expect(adapter.getStatus().reconnectAttempts).toBe(1);
    vi.advanceTimersByTime(1000);
    expect(connect).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(60_000);
    expect(connect).toHaveBeenCalledTimes(2);
    adapter.close();
  });

  it('backs off exponentially, capped at the maximum interval', () => {
    const { adapter } = build({ reconnectIntervalMs: 1000, reconnectBackoffMultiplier: 2, maxReconnectIntervalMs: 3000, maxReconnectAttempts: 10 });
    adapter.init(EQUIPMENT);
    const gaps = [];
    let last = Date.now();
    for (let i = 0; i < 4; i += 1) {
      lastClient().refuse();
      const before = connect.mock.calls.length;
      while (connect.mock.calls.length === before) vi.advanceTimersByTime(100);
      gaps.push(Date.now() - last);
      last = Date.now();
    }
    expect(gaps).toEqual([1000, 2000, 3000, 3000]);
    adapter.close();
  });

  it('stops after maxReconnectAttempts', () => {
    const { adapter } = build({ reconnectIntervalMs: 10, reconnectBackoffMultiplier: 1, maxReconnectAttempts: 3 });
    adapter.init(EQUIPMENT);
    for (let i = 0; i < 10; i += 1) {
      lastClient().refuse();
      vi.advanceTimersByTime(10);
    }
    // The first connection plus three retries.
    expect(connect).toHaveBeenCalledTimes(4);
    adapter.close();
  });

  it('resets the attempt count after a successful reconnect, and resubscribes', () => {
    const { adapter } = build({ reconnectIntervalMs: 10, reconnectBackoffMultiplier: 1 });
    adapter.init(EQUIPMENT);
    lastClient().refuse();
    vi.advanceTimersByTime(10);
    lastClient().acceptConnection();
    expect(adapter.getStatus().reconnectAttempts).toBe(0);
    expect(lastClient().subscriptions).toHaveLength(2);
    adapter.close();
  });

  it('reconnects after an established connection drops', () => {
    const { adapter, onMessage } = build({ reconnectIntervalMs: 10 });
    adapter.init(EQUIPMENT);
    lastClient().acceptConnection();
    lastClient().drop();
    vi.advanceTimersByTime(10);
    expect(connect).toHaveBeenCalledTimes(2);
    lastClient().acceptConnection();
    lastClient().deliver('zigbee2mqtt/bike-a', { vibration: true });
    expect(onMessage).toHaveBeenCalledTimes(1);
    adapter.close();
  });

  it('leaves no second client behind when a refused connection is retried', () => {
    const { adapter } = build({ reconnectIntervalMs: 10 });
    adapter.init(EQUIPMENT);
    lastClient().refuse();
    vi.advanceTimersByTime(10_000);
    // Every client but the current one has been ended or was never duplicated.
    const live = clients.filter((c) => !c.ended);
    expect(live).toHaveLength(1);
    adapter.close();
    expect(clients.every((c) => c.ended)).toBe(true);
  });
});

describe('reconnect — a replaced client', () => {
  it('ignores late events from a client it has already replaced', () => {
    const { adapter, onMessage } = build({ reconnectIntervalMs: 10 });
    adapter.init(EQUIPMENT);
    const stale = lastClient();
    stale.refuse();
    vi.advanceTimersByTime(10);
    const current = lastClient();
    current.acceptConnection();
    // The old socket finally closes, errors, and even delivers a buffered frame.
    stale.emit('close');
    stale.emit('error', Object.assign(new Error('late'), { code: 'ECONNREFUSED' }));
    stale.deliver('zigbee2mqtt/bike-a', { vibration: true });
    vi.advanceTimersByTime(10_000);
    expect(connect).toHaveBeenCalledTimes(2);
    expect(adapter.getStatus().reconnectAttempts).toBe(0);
    expect(onMessage).not.toHaveBeenCalled();
    current.deliver('zigbee2mqtt/bike-a', { vibration: true });
    expect(onMessage).toHaveBeenCalledTimes(1);
    adapter.close();
  });
});

describe('close', () => {
  it('cancels a pending reconnect and ends the client', () => {
    const { adapter } = build({ reconnectIntervalMs: 1000 });
    adapter.init(EQUIPMENT);
    const first = lastClient();
    first.refuse();
    adapter.close();
    vi.advanceTimersByTime(10_000);
    expect(connect).toHaveBeenCalledTimes(1);
    expect(first.end).toHaveBeenCalled();
    expect(adapter.isConnected()).toBe(false);
  });

  it('does not reconnect on the close that its own shutdown causes', () => {
    const { adapter } = build({ reconnectIntervalMs: 10 });
    adapter.init(EQUIPMENT);
    const client = lastClient();
    client.acceptConnection();
    adapter.close();
    client.emit('close');
    vi.advanceTimersByTime(1000);
    expect(connect).toHaveBeenCalledTimes(1);
  });
});

describe('validatePayload', () => {
  it('accepts a minimal reading and nullable numeric fields', () => {
    const { adapter } = build();
    expect(adapter.validatePayload({ vibration: false })).toEqual({ valid: true, errors: [] });
    expect(adapter.validatePayload({ vibration: true, x_axis: null, battery: 0, voltage: 3000 })).toEqual({ valid: true, errors: [] });
  });

  it('reports every problem at once', () => {
    const { adapter } = build();
    const { valid, errors } = adapter.validatePayload({ vibration: 1, y_axis: 'a', battery: 101 });
    expect(valid).toBe(false);
    expect(errors).toHaveLength(3);
  });
});

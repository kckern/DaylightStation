/**
 * TVControlAdapter — TV power through Home Assistant scripts and a state sensor.
 *
 * Driven over the REAL HomeAssistantAdapter (the production gateway, so the
 * `{ok}` / `{reached, finalState}` / `{state}` shapes this adapter reads are the
 * ones it is actually given). The only fake is the HTTP edge: a small scripted
 * Home Assistant whose scripts flip a sensor after a number of polls. The clock
 * is faked so the 2 s polling loop runs instantly.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TVControlAdapter } from './TVControlAdapter.mjs';
import { HomeAssistantAdapter } from '../homeassistant/HomeAssistantAdapter.mjs';

const silentLogger = { debug() {}, info() {}, warn() {}, error() {}, sampled() {} };

/**
 * A fake Home Assistant behind an HttpClient-shaped object.
 * `scripts[entityId]` is `{ sets: [sensor, value], afterPolls }`: running it
 * makes `sensor` read `value` once it has been polled `afterPolls` more times.
 */
function fakeHomeAssistant({ states = {}, scripts = {}, failScripts = new Set(), unreachable = false } = {}) {
  const live = { ...states };
  const pending = [];
  const calls = [];
  const httpClient = {
    async get(url) {
      calls.push({ method: 'GET', url });
      if (unreachable) throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
      const id = decodeURIComponent(url.split('/api/states/')[1]);
      for (const p of pending) {
        if (p.sensor === id && p.polls-- <= 0) live[p.sensor] = p.value;
      }
      if (!(id in live)) throw Object.assign(new Error('HTTP 404'), { code: 'NOT_FOUND' });
      return { status: 200, ok: true, data: { entity_id: id, state: live[id], last_changed: '2026-11-29T08:00:00Z', attributes: {} } };
    },
    async post(url, body) {
      calls.push({ method: 'POST', url, body });
      const entity = body?.entity_id;
      if (failScripts.has(entity)) throw new Error('HTTP 500 script failed');
      const script = scripts[entity];
      if (script) pending.push({ sensor: script.sets[0], value: script.sets[1], polls: script.afterPolls ?? 0 });
      return { status: 200, ok: true, data: [] };
    },
  };
  const scriptRuns = () => calls.filter((c) => c.method === 'POST').map((c) => c.body.entity_id);
  const polls = () => calls.filter((c) => c.method === 'GET').length;
  return { httpClient, live, scriptRuns, polls };
}

const LR = {
  sensor: 'binary_sensor.living_room_tv_state',
  on: 'script.living_room_tv_on',
  off: 'script.living_room_tv_off',
  volume: 'script.living_room_tv_volume',
};

function build({ ha, config = {} } = {}) {
  const gateway = new HomeAssistantAdapter(
    { baseUrl: 'http://ha.test:8123/', token: 't' },
    { httpClient: ha.httpClient, logger: silentLogger },
  );
  return new TVControlAdapter({ gateway, ...config }, { logger: silentLogger });
}

/** Run an adapter call to completion under fake timers. */
async function settle(promise) {
  await vi.runAllTimersAsync();
  return promise;
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('construction', () => {
  it('refuses to build without a gateway', () => {
    expect(() => new TVControlAdapter({})).toThrow(/gateway/);
    expect(() => new TVControlAdapter()).toThrow(/gateway/);
  });

  it('knows the two built-in locations and any configured ones', () => {
    const ha = fakeHomeAssistant();
    const tv = build({ ha, config: { locations: { garage: { name: 'garage', stateSensor: 'binary_sensor.garage_tv_state', onScript: 'script.garage_tv_on', offScript: 'script.garage_tv_off' } } } });
    expect(tv.getLocations().sort()).toEqual(['garage', 'living_room', 'office']);
  });
});

describe('turnOn', () => {
  it('runs the on script and waits for the sensor to read on', async () => {
    const ha = fakeHomeAssistant({ states: { [LR.sensor]: 'off' }, scripts: { [LR.on]: { sets: [LR.sensor, 'on'], afterPolls: 2 } } });
    const tv = build({ ha });
    const result = await settle(tv.turnOn());
    expect(result).toMatchObject({ ok: true, location: 'living_room', action: 'on', previousState: 'off', currentState: 'on' });
    expect(ha.scriptRuns()).toEqual([LR.on]);
    // One read for the starting state, then the wait loop polls until it flips.
    expect(ha.polls()).toBeGreaterThanOrEqual(3);
  });

  it('only sets the volume when the TV is already on, never re-sends power', async () => {
    const ha = fakeHomeAssistant({ states: { [LR.sensor]: 'on' } });
    const tv = build({ ha });
    const result = await settle(tv.turnOn('living_room'));
    expect(result).toMatchObject({ ok: true, previousState: 'on', currentState: 'on' });
    expect(ha.scriptRuns()).toEqual([LR.volume]);
  });

  it('reports a timeout, with the state it was stuck in, when the sensor never turns on', async () => {
    const ha = fakeHomeAssistant({ states: { [LR.sensor]: 'off' } });
    const tv = build({ ha, config: { waitOptions: { timeoutMs: 6000, pollIntervalMs: 1000 } } });
    const result = await settle(tv.turnOn());
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/Timeout.*turn on.*final state: off/);
    expect(result.previousState).toBe('off');
    expect(result.currentState).toBe('unknown');
    // The configured window bounds the polling: about timeout / interval reads.
    expect(ha.polls()).toBeGreaterThanOrEqual(6);
    expect(ha.polls()).toBeLessThanOrEqual(8);
    expect(tv.getMetrics().operations.on).toEqual({ attempts: 1, success: 0 });
  });

  it('fails without waiting when Home Assistant rejects the on script', async () => {
    const ha = fakeHomeAssistant({ states: { [LR.sensor]: 'off' }, failScripts: new Set([LR.on]) });
    const tv = build({ ha });
    const result = await settle(tv.turnOn());
    expect(result).toMatchObject({ ok: false, previousState: 'off' });
    expect(result.error).toMatch(/script failed/);
    expect(ha.polls()).toBe(1);
  });

  it('still tries the on script when the sensor cannot be read', async () => {
    const ha = fakeHomeAssistant({ states: {}, scripts: { [LR.on]: { sets: [LR.sensor, 'on'] } } });
    const tv = build({ ha });
    const result = await settle(tv.turnOn());
    expect(ha.scriptRuns()).toEqual([LR.on]);
    expect(result).toMatchObject({ ok: true, previousState: 'unknown', currentState: 'on' });
  });

  it('answers an unknown location without touching Home Assistant', async () => {
    const ha = fakeHomeAssistant();
    const tv = build({ ha });
    const result = await settle(tv.turnOn('attic'));
    expect(result).toMatchObject({ ok: false, location: 'attic', action: 'on', error: 'Unknown location' });
    expect(ha.polls() + ha.scriptRuns().length).toBe(0);
  });

  it('uses the configured default location and its own entities', async () => {
    const garage = { name: 'garage', stateSensor: 'binary_sensor.garage_tv_state', onScript: 'script.garage_tv_on', offScript: 'script.garage_tv_off' };
    const ha = fakeHomeAssistant({ states: { [garage.stateSensor]: 'off' }, scripts: { [garage.onScript]: { sets: [garage.stateSensor, 'on'] } } });
    const tv = build({ ha, config: { locations: { garage }, defaultLocation: 'garage' } });
    const result = await settle(tv.turnOn());
    expect(result).toMatchObject({ ok: true, location: 'garage' });
    expect(ha.scriptRuns()).toEqual(['script.garage_tv_on']);
  });

  it('does not run a volume script for an already-on location that has none', async () => {
    const garage = { name: 'garage', stateSensor: 'binary_sensor.garage_tv_state', onScript: 'script.garage_tv_on', offScript: 'script.garage_tv_off' };
    const ha = fakeHomeAssistant({ states: { [garage.stateSensor]: 'on' } });
    const tv = build({ ha, config: { locations: { garage } } });
    const result = await settle(tv.turnOn('garage'));
    expect(result.ok).toBe(true);
    expect(ha.scriptRuns()).toEqual([]);
  });
});

describe('turnOff', () => {
  it('does nothing when the TV is already off', async () => {
    const ha = fakeHomeAssistant({ states: { [LR.sensor]: 'off' } });
    const tv = build({ ha });
    const result = await settle(tv.turnOff());
    expect(result).toMatchObject({ ok: true, action: 'off', previousState: 'off', currentState: 'off' });
    expect(ha.scriptRuns()).toEqual([]);
  });

  it('runs the off script and waits for the sensor to read off', async () => {
    const ha = fakeHomeAssistant({ states: { [LR.sensor]: 'on' }, scripts: { [LR.off]: { sets: [LR.sensor, 'off'], afterPolls: 1 } } });
    const tv = build({ ha });
    const result = await settle(tv.turnOff());
    expect(result).toMatchObject({ ok: true, previousState: 'on', currentState: 'off' });
    expect(ha.scriptRuns()).toEqual([LR.off]);
  });

  it('reports a timeout when the TV stays on', async () => {
    const ha = fakeHomeAssistant({ states: { [LR.sensor]: 'on' } });
    const tv = build({ ha, config: { waitOptions: { timeoutMs: 4000, pollIntervalMs: 1000 } } });
    const result = await settle(tv.turnOff());
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/turn off.*final state: on/);
  });
});

describe('toggle', () => {
  it('turns an on TV off, labelled as a toggle', async () => {
    const ha = fakeHomeAssistant({ states: { [LR.sensor]: 'on' }, scripts: { [LR.off]: { sets: [LR.sensor, 'off'] } } });
    const tv = build({ ha });
    const result = await settle(tv.toggle());
    expect(result).toMatchObject({ ok: true, action: 'toggle', currentState: 'off' });
    expect(ha.scriptRuns()).toEqual([LR.off]);
    expect(ha.live[LR.sensor]).toBe('off');
  });

  it('turns an off (or unreadable) TV on', async () => {
    const ha = fakeHomeAssistant({ states: { [LR.sensor]: 'off' }, scripts: { [LR.on]: { sets: [LR.sensor, 'on'] } } });
    const tv = build({ ha });
    const result = await settle(tv.toggle('living_room'));
    expect(result).toMatchObject({ ok: true, action: 'toggle', currentState: 'on' });
    expect(ha.scriptRuns()).toEqual([LR.on]);
  });

  it('counts a failed toggle as an attempt, not a success', async () => {
    const ha = fakeHomeAssistant({ states: { [LR.sensor]: 'off' }, failScripts: new Set([LR.on]) });
    const tv = build({ ha });
    const result = await settle(tv.toggle());
    expect(result).toMatchObject({ ok: false, action: 'toggle' });
    expect(tv.getMetrics().operations.toggle).toEqual({ attempts: 1, success: 0 });
  });

  it('answers an unknown location', async () => {
    const tv = build({ ha: fakeHomeAssistant() });
    await expect(settle(tv.toggle('attic'))).resolves.toMatchObject({ ok: false, error: 'Unknown location' });
  });
});

describe('setVolume', () => {
  it('runs the location volume script', async () => {
    const ha = fakeHomeAssistant();
    const tv = build({ ha });
    const result = await settle(tv.setVolume('office'));
    expect(result).toMatchObject({ ok: true, location: 'office', action: 'volume' });
    expect(ha.scriptRuns()).toEqual(['script.office_tv_volume']);
  });

  it('refuses a location with no volume script', async () => {
    const garage = { name: 'garage', stateSensor: 's', onScript: 'a', offScript: 'b' };
    const ha = fakeHomeAssistant();
    const tv = build({ ha, config: { locations: { garage } } });
    const result = await settle(tv.setVolume('garage'));
    expect(result).toMatchObject({ ok: false, error: 'No volume script configured' });
    expect(ha.scriptRuns()).toEqual([]);
  });

  it('reports a failed volume script', async () => {
    const ha = fakeHomeAssistant({ failScripts: new Set([LR.volume]) });
    const tv = build({ ha });
    const result = await settle(tv.setVolume());
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/script failed/);
  });
});

describe('getState', () => {
  it('returns the location state from its sensor', async () => {
    const ha = fakeHomeAssistant({ states: { [LR.sensor]: 'on' } });
    const tv = build({ ha });
    await expect(tv.getState()).resolves.toEqual({ location: 'living_room', state: 'on', lastChanged: '2026-11-29T08:00:00Z' });
  });

  it('returns null for an unknown location or an unreadable sensor', async () => {
    const tv = build({ ha: fakeHomeAssistant({ unreachable: true }) });
    await expect(tv.getState('attic')).resolves.toBeNull();
    await expect(tv.getState('office')).resolves.toBeNull();
  });
});

describe('getMetrics', () => {
  it('counts attempts and successes per operation and per location', async () => {
    const ha = fakeHomeAssistant({
      states: { [LR.sensor]: 'off', 'binary_sensor.office_tv_state': 'on' },
      scripts: { [LR.on]: { sets: [LR.sensor, 'on'] } },
      failScripts: new Set(['script.office_tv_off']),
    });
    const tv = build({ ha });
    await settle(tv.turnOn());
    await settle(tv.turnOff('office'));
    const m = tv.getMetrics();
    expect(m.operations.on).toEqual({ attempts: 1, success: 1 });
    expect(m.operations.off).toEqual({ attempts: 1, success: 0 });
    expect(m.byLocation).toEqual({ living_room: { attempts: 1, success: 1 }, office: { attempts: 1, success: 0 } });
    expect(m.locations).toEqual(expect.arrayContaining(['living_room', 'office']));
  });
});

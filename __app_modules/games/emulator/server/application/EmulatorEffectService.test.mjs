// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { EmulatorEffectService, normalizeEffectRegistry } from './EmulatorEffectService.mjs';

const REGISTRY = {
  min_interval_ms: 3000,
  effects: {
    underground_lights: {
      snapshot: ['light.garage_light_switch', 'light.garage_ceiling_led_strip'],
      hold_zone_lighting: true,
      max_seconds: 60,
      enter: [
        { service: 'light.turn_off', entity_id: 'light.garage_light_switch' },
        { scene: 'scene.garage_led_blue' },
      ],
      exit: [],
    },
  },
};

function harness(registry = REGISTRY, { stateRepository = null, startAt = 1_000_000 } = {}) {
  let t = startAt;
  const timers = [];
  const calls = [];
  const gateway = { callService: vi.fn(async (domain, service, data) => { calls.push([`${domain}.${service}`, data]); return { ok: true }; }) };
  const lightingHold = { hold: vi.fn(), release: vi.fn() };
  const svc = new EmulatorEffectService({
    readRegistry: () => registry,
    haGateway: gateway,
    lightingHold,
    now: () => t,
    setTimer: (fn, ms) => { const h = { fn, at: t + ms }; timers.push(h); return h; },
    clearTimer: (h) => { const i = timers.indexOf(h); if (i >= 0) timers.splice(i, 1); },
    stateRepository,
  });
  const settle = () => new Promise((r) => setTimeout(r, 0));
  async function advance(ms) {
    await settle(); // let in-flight applies finish at the current time
    t += ms;
    for (;;) {
      const due = timers.filter((h) => h.at <= t).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      timers.splice(timers.indexOf(due), 1);
      due.fn();
      await settle();
    }
    await settle();
  }
  return { svc, calls, gateway, lightingHold, settle, advance, timers };
}

describe('normalizeEffectRegistry', () => {
  // Effects drive real lights: no `screens:` list means no screen may run one.
  it('reads the screens allowed to run effects, closed when absent', () => {
    expect(normalizeEffectRegistry({ effects: {} }).screens).toEqual([]);
    expect(normalizeEffectRegistry({ screens: [' garage-tv ', '', 3], effects: {} }).screens).toEqual(['garage-tv']);
  });

  it('drops effects with an unknown step kind or a bad entity', () => {
    const warn = vi.fn();
    const { effects } = normalizeEffectRegistry({
      effects: {
        good: { enter: [{ scene: 'scene.a' }] },
        bad_step: { enter: [{ shell: 'rm -rf' }] },
        bad_entity: { enter: [{ service: 'light.turn_off', entity_id: 'not an entity' }] },
        bad_snapshot: { snapshot: ['nope'], enter: [] },
      },
    }, { warn });
    expect([...effects.keys()]).toEqual(['good']);
    expect(warn).toHaveBeenCalledTimes(3);
  });
});

describe('EmulatorEffectService', () => {
  it('refuses ids that are not in the registry, and bad phases', () => {
    const { svc, gateway } = harness();
    expect(svc.request('script.anything', 'enter')).toMatchObject({ ok: false, code: 'invalid_request' });
    expect(svc.request('unknown', 'enter')).toMatchObject({ ok: false, code: 'unknown_effect' });
    expect(svc.request('underground_lights', 'toggle')).toMatchObject({ ok: false, code: 'invalid_request' });
    expect(gateway.callService).not.toHaveBeenCalled();
  });

  it('enter snapshots, holds zone lighting, then runs the steps in order', async () => {
    const { svc, calls, lightingHold, settle } = harness();
    expect(svc.request('underground_lights', 'enter', { game: 'super-mario-land' })).toEqual({ ok: true, status: 'applying' });
    await settle();
    expect(lightingHold.hold).toHaveBeenCalledWith('arcade:underground_lights');
    expect(calls).toEqual([
      ['scene.create', { scene_id: 'arcade_restore_underground_lights', snapshot_entities: ['light.garage_light_switch', 'light.garage_ceiling_led_strip'] }],
      ['light.turn_off', { entity_id: 'light.garage_light_switch' }],
      ['scene.turn_on', { entity_id: 'scene.garage_led_blue' }],
    ]);
  });

  it('exit restores the snapshot and releases zone lighting', async () => {
    const { svc, calls, lightingHold, advance } = harness();
    svc.request('underground_lights', 'enter');
    await advance(5000);
    calls.length = 0;
    expect(svc.request('underground_lights', 'exit').status).toBe('applying');
    await advance(0);
    expect(calls).toEqual([['scene.turn_on', { entity_id: 'scene.arcade_restore_underground_lights' }]]);
    expect(lightingHold.release).toHaveBeenCalledWith('arcade:underground_lights');
  });

  it('a quick in-and-out inside the interval changes nothing', async () => {
    const { svc, calls, advance } = harness();
    svc.request('underground_lights', 'enter');
    await advance(0);
    const afterEnter = calls.length;
    expect(svc.request('underground_lights', 'exit').status).toBe('queued');
    expect(svc.request('underground_lights', 'enter').status).toBe('unchanged');
    await advance(5000);
    expect(calls.length).toBe(afterEnter);
  });

  it('an exit inside the interval is applied once the interval has passed', async () => {
    const { svc, calls, advance } = harness();
    svc.request('underground_lights', 'enter');
    await advance(1000);
    calls.length = 0;
    expect(svc.request('underground_lights', 'exit').status).toBe('queued');
    await advance(1000);
    expect(calls).toEqual([]);
    await advance(1500);
    expect(calls).toEqual([['scene.turn_on', { entity_id: 'scene.arcade_restore_underground_lights' }]]);
  });

  it('exits on its own after max_seconds if no exit ever arrives', async () => {
    const { svc, calls, lightingHold, advance } = harness();
    svc.request('underground_lights', 'enter');
    await advance(0);
    calls.length = 0;
    await advance(60_000);
    expect(calls).toEqual([['scene.turn_on', { entity_id: 'scene.arcade_restore_underground_lights' }]]);
    expect(lightingHold.release).toHaveBeenCalled();
    expect(svc.getStatus().underground_lights.applied).toBe('exit');
  });

  it('reports unavailable without a Home Assistant gateway', () => {
    const svc = new EmulatorEffectService({ readRegistry: () => REGISTRY, haGateway: null, setTimer: () => 0, clearTimer: () => {} });
    expect(svc.request('underground_lights', 'enter')).toMatchObject({ ok: false, code: 'unavailable' });
  });
});

function memoryStore(initial = {}) {
  let state = initial;
  return { read: vi.fn(() => state), write: vi.fn((next) => { state = JSON.parse(JSON.stringify(next)); }), get state() { return state; } };
}

describe('EmulatorEffectService across a restart', () => {
  it('records an entered effect and forgets it on exit', async () => {
    const store = memoryStore();
    const { svc, advance } = harness(REGISTRY, { stateRepository: store });
    svc.request('underground_lights', 'enter', { game: 'super-mario-land' });
    await advance(0);
    expect(store.state).toEqual({ underground_lights: { applied: 'enter', enteredAt: 1_000_000, game: 'super-mario-land' } });
    svc.request('underground_lights', 'exit');
    await advance(3000);
    expect(store.state).toEqual({});
  });

  it('an exit after a restart restores the snapshot taken before it (no stuck lights)', async () => {
    const store = memoryStore({ underground_lights: { applied: 'enter', enteredAt: 1_000_000, game: 'pokemon-crystal' } });
    const { svc, calls, lightingHold, settle } = harness(REGISTRY, { stateRepository: store, startAt: 1_010_000 });
    expect(svc.request('underground_lights', 'exit')).toEqual({ ok: true, status: 'applying' });
    await settle();
    expect(calls.map((c) => c[0])).toEqual(['scene.turn_on']);
    expect(calls[0][1]).toEqual({ entity_id: 'scene.arcade_restore_underground_lights' });
    expect(lightingHold.release).toHaveBeenCalledWith('arcade:underground_lights');
    expect(store.state).toEqual({});
  });

  it('an enter after a restart does not snapshot the effect\'s own lights over the room', async () => {
    const store = memoryStore({ underground_lights: { applied: 'enter', enteredAt: 1_000_000, game: null } });
    const { svc, gateway } = harness(REGISTRY, { stateRepository: store, startAt: 1_010_000 });
    expect(svc.request('underground_lights', 'enter')).toEqual({ ok: true, status: 'unchanged' });
    expect(gateway.callService).not.toHaveBeenCalled();
  });

  it('resume holds zone lighting and keeps the rest of max_seconds', async () => {
    const store = memoryStore({ underground_lights: { applied: 'enter', enteredAt: 1_000_000, game: null } });
    const { svc, calls, lightingHold, advance } = harness(REGISTRY, { stateRepository: store, startAt: 1_040_000 });
    svc.resume();
    expect(lightingHold.hold).toHaveBeenCalledWith('arcade:underground_lights');
    await advance(19_000);
    expect(calls).toEqual([]);
    await advance(1_000); // 60 s after the enter
    expect(calls.map((c) => c[0])).toEqual(['scene.turn_on']);
    expect(store.state).toEqual({});
  });

  it('resume exits at once an effect already past max_seconds, and drops ids no longer in the registry', async () => {
    const store = memoryStore({
      underground_lights: { applied: 'enter', enteredAt: 1_000_000, game: null },
      retired_effect: { applied: 'enter', enteredAt: 1_000_000, game: null },
    });
    const { svc, calls, settle } = harness(REGISTRY, { stateRepository: store, startAt: 1_100_000 });
    svc.resume();
    await settle();
    expect(calls.map((c) => c[0])).toEqual(['scene.turn_on']);
    await settle();
    expect(store.state).toEqual({});
  });
});


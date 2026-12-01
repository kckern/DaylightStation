// Fitness writers that announce nothing on the bus tell the economy's Gem
// Board directly (`onEvidenceChanged`), so its kept board is dropped at once
// instead of at the 60 s backstop.
import { describe, it, expect, vi } from 'vitest';
import { CycleRaceService } from './CycleRaceService.mjs';
import { SkylineGliderRunService } from './SkylineGliderRunService.mjs';
import { createSessionsChangedFanout } from '../../composition/sessionsChangedFanout.mjs';

const glider = (id = 'run-1') => ({ schema: 'skyline-glider-run/v1', run: { id, course_id: 'mountain-pass', status: 'completed', duration_s: 60,
  started_at: '2026-10-06T17:00:00.000Z', ended_at: '2026-10-06T17:01:00.000Z' }, rider: { user_id: 'kid1' }, collectibles: [] });

describe('fitness earnings evidence writers', () => {
  it('a cycle race saved tells the economy; a refused zero-distance race does not', async () => {
    const onEvidenceChanged = vi.fn();
    const svc = new CycleRaceService({ datastore: { save: async () => 'race.yml' }, onEvidenceChanged });
    await svc.save({ race: { id: 'r1' }, participants: { kid1: { final_distance_m: 900 } } }, 'home');
    expect(onEvidenceChanged).toHaveBeenCalledWith('fitness.cycle-race');
    onEvidenceChanged.mockClear();
    svc.save({ race: { id: 'r2' }, participants: { kid1: { final_distance_m: 0 } } }, 'home');
    expect(onEvidenceChanged).not.toHaveBeenCalled();
  });

  it('a race save that throws in the hook still saves', async () => {
    const svc = new CycleRaceService({ datastore: { save: async () => 'race.yml' }, onEvidenceChanged: () => { throw new Error('boom'); } });
    await expect(svc.save({ race: { id: 'r1' }, participants: { kid1: { final_distance_m: 900 } } }, 'home')).resolves.toBe('race.yml');
  });

  it('a new Skyline Glider run tells the economy; a repeat of a saved run does not', async () => {
    const onEvidenceChanged = vi.fn();
    const store = new Map();
    const datastore = { findById: async (id) => store.get(id) ?? null, create: async (r) => { store.set(r.run.id, r); return 'run.yml'; } };
    const svc = new SkylineGliderRunService({ datastore, onEvidenceChanged, logger: { info() {}, warn() {} } });
    await svc.save(glider(), 'home');
    expect(onEvidenceChanged).toHaveBeenCalledWith('fitness.skyline-glider-run');
    onEvidenceChanged.mockClear();
    await svc.save(glider(), 'home');
    expect(onEvidenceChanged).not.toHaveBeenCalled();
  });

  it('a workout saved or deleted reaches both the state-gates reconcile and the economy', async () => {
    const reconcile = vi.fn();
    const onEvidenceChanged = vi.fn();
    const fanout = createSessionsChangedFanout({ stateGatesProducer: { requestReconcile: reconcile }, onEvidenceChanged });
    await fanout({ operation: 'saved', sessionId: 's1' });
    await fanout({ operation: 'deleted', sessionId: 's1' });
    expect(reconcile).toHaveBeenCalledTimes(2);
    expect(onEvidenceChanged.mock.calls).toEqual([['fitness.session-saved'], ['fitness.session-deleted']]);
  });

  it('the fanout without a producer or a hook does nothing and never throws', async () => {
    await expect(createSessionsChangedFanout({})({ operation: 'saved' })).resolves.toBeUndefined();
    const fanout = createSessionsChangedFanout({ onEvidenceChanged: () => { throw new Error('boom'); } });
    await expect(fanout({ operation: 'saved' })).resolves.toBeUndefined();
  });
});

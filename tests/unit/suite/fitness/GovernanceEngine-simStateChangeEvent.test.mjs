import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.doMock('#frontend/lib/logging/Logger.js', () => ({
  default: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), sampled: vi.fn() }),
  getLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), sampled: vi.fn() })
}));
const { GovernanceEngine } = await import("../../../../__app_modules/wellness/fitness/browser/hooks/fitness/GovernanceEngine.js");

describe('GovernanceEngine.onCycleStateChange callback', () => {
  let engine;

  beforeEach(() => {
    globalThis.window = {};
    engine = new GovernanceEngine({ roster: [], snapshot: { zoneConfig: [] } });
  });

  it('calls onCycleStateChange when cycleState mutates between calls to _updateGlobalState', () => {
    const cb = vi.fn();
    engine.onCycleStateChange = cb;
    engine.challengeState = {
      activeChallenge: { type: 'cycle', cycleState: 'init', equipment: 'bike_b', rider: 'user_2' }
    };
    engine._updateGlobalState();
    expect(cb).toHaveBeenCalledTimes(1);

    engine._updateGlobalState();
    expect(cb).toHaveBeenCalledTimes(1);

    engine.challengeState.activeChallenge.cycleState = 'ramp';
    engine._updateGlobalState();
    expect(cb).toHaveBeenCalledTimes(2);
  });

  it('does nothing when no callback is registered', () => {
    engine.challengeState = {
      activeChallenge: { type: 'cycle', cycleState: 'init', equipment: 'x', rider: 'a' }
    };
    expect(() => engine._updateGlobalState()).not.toThrow();
  });

  it('fires when challenge transitions from active to null (clear)', () => {
    const cb = vi.fn();
    engine.onCycleStateChange = cb;
    engine.challengeState = {
      activeChallenge: { type: 'cycle', cycleState: 'maintain', equipment: 'x', rider: 'a' }
    };
    engine._updateGlobalState();
    expect(cb).toHaveBeenCalledTimes(1);

    engine.challengeState = null;
    engine._updateGlobalState();
    expect(cb).toHaveBeenCalledTimes(2);
  });

  it('fires onCycleStateChange when tickManualCycle runs and cycle signature changes', () => {
    // Cadence samples only count while fresh against the engine clock
    // (CYCLE_SENSOR_FRESHNESS_MS), so drive the clock alongside the sample ts.
    let clock = 100;
    engine = new GovernanceEngine({ roster: [], snapshot: { zoneConfig: [] } }, { now: () => clock });
    const cb = vi.fn();
    engine.onCycleStateChange = cb;
    engine.media = null; // hits no-media early-return → tickManualCycle path
    engine._latestInputs = {
      activeParticipants: ['user_1'],
      userZoneMap: { user_1: 'hot' },
      equipmentCadenceMap: { bike_b: { rpm: 0, ts: 100, connected: true } }
    };
    engine.challengeState = {
      activeChallenge: {
        id: 'cyc_1',
        type: 'cycle',
        cycleState: 'init',
        equipment: 'bike_b',
        rider: 'user_1',
        manualTrigger: true,
        currentPhaseIndex: 0,
        totalPhases: 1,
        generatedPhases: [{ hiRpm: 50, loRpm: 38, rampSeconds: 0, maintainSeconds: 20 }],
        phaseProgressMs: 0,
        initElapsedMs: 0,
        initTotalMs: 60000,
        status: 'pending',
        selection: { init: { minRpm: 30 } }
      }
    };
    // First evaluate establishes the init signature with a fresh, sub-threshold sample.
    engine.evaluate({});
    const callsAfterFirst = cb.mock.calls.length;

    // A newer cadence sample whose filtered value clears the threshold advances init → ramp.
    clock = 101;
    engine._latestInputs.equipmentCadenceMap.bike_b = { rpm: 100, ts: 101, connected: true };
    engine.evaluate({});
    expect(cb.mock.calls.length).toBeGreaterThan(callsAfterFirst);
  });
});

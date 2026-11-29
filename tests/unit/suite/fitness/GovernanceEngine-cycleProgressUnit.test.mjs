import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.doMock('#frontend/lib/logging/Logger.js', () => ({
  default: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), sampled: vi.fn() }),
  getLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), sampled: vi.fn() })
}));

const { GovernanceEngine } = await import("../../../../__app_modules/wellness/fitness/browser/hooks/fitness/GovernanceEngine.js");

describe('Cycle phaseProgressPct unit consistency', () => {
  let engine;

  beforeEach(() => {
    globalThis.window = {};
    engine = new GovernanceEngine({ roster: [], snapshot: { zoneConfig: [] } });
    engine.media = null;
    engine._latestInputs = {
      activeParticipants: ['user_1'],
      userZoneMap: { user_1: 'hot' },
      equipmentCadenceMap: { bike_b: { rpm: 90, connected: true, ts: Date.now() } }
    };
    engine.challengeState = {
      activeChallenge: {
        id: 'cyc_1',
        type: 'cycle',
        cycleState: 'maintain',
        equipment: 'bike_b',
        rider: 'user_1',
        manualTrigger: true,
        currentPhaseIndex: 0,
        totalPhases: 2,
        generatedPhases: [
          { hiRpm: 50, loRpm: 38, rampSeconds: 10, maintainSeconds: 20 },
          { hiRpm: 60, loRpm: 45, rampSeconds: 10, maintainSeconds: 20 }
        ],
        phaseProgressMs: 9000,
        status: 'pending',
        selection: { init: { minRpm: 30 } },
        _lastCycleTs: Date.now()
      }
    };
  });

  it('manualCycle path writes phaseProgressPct as a 0-1 float', () => {
    engine.evaluate({});
    const got = engine.challengeState.activeChallenge.phaseProgressPct;
    expect(got).toBeGreaterThanOrEqual(0);
    expect(got).toBeLessThanOrEqual(1);
    expect(got).toBeCloseTo(0.45, 1);
  });

  it('window.__fitnessGovernance.phaseProgressPct is also 0-1 float', () => {
    engine.evaluate({});
    const gov = window.__fitnessGovernance;
    expect(gov.phaseProgressPct).toBeGreaterThanOrEqual(0);
    expect(gov.phaseProgressPct).toBeLessThanOrEqual(1);
    expect(gov.phaseProgressPct).toBeCloseTo(0.45, 1);
  });
});

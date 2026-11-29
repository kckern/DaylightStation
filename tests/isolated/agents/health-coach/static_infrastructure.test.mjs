import { describe, it, expect, vi } from 'vitest';
import { HealthCoachAgent } from "../../../../__app_modules/wellness/health/server/application/agents/health-coach/HealthCoachAgent.mjs";
import { AgentConfigProjection } from '../../../../__capabilities/agent-runtime/server/adapters/AgentConfigProjection.mjs';

const project = (yaml) => new AgentConfigProjection({ configService: { getAppConfig: () => yaml } });

describe('HealthCoachAgent.getMemoryConfig', () => {
  it('reads last_messages from configService when present', () => {
    const cfg = HealthCoachAgent.getMemoryConfig({
      agentConfigProjection: project({
          default: { memory: { last_messages: 75 } },
          overrides: {},
      }),
    });
    expect(cfg).toBeTruthy();
    expect(cfg.lastMessages).toBe(75);
  });

  it('returns null in safe-state default when no configService (Mastra bug guard)', () => {
    const cfg = HealthCoachAgent.getMemoryConfig({ agentConfigProjection: null });
    // Hardcoded defaults disable all memory features, so getMemoryConfig
    // returns null (no Memory attached). Re-enable in agents.yml when
    // upstream Mastra is fixed.
    expect(cfg).toBe(null);
  });

  it('returns null when all memory features are disabled (Mastra schema-compat bug guard)', () => {
    const cfg = HealthCoachAgent.getMemoryConfig({
      agentConfigProjection: project({
          default: {
            memory: {
              last_messages: false,
              working_memory: { enabled: false },
              semantic_recall: { enabled: false },
            },
          },
          overrides: {},
      }),
    });
    expect(cfg).toBe(null);
  });

  it('attaches working memory template when enabled in config', () => {
    const cfg = HealthCoachAgent.getMemoryConfig({
      agentConfigProjection: project({
          default: {
            memory: {
              working_memory: { enabled: true, scope: 'resource' },
            },
          },
      }),
    });
    expect(cfg.workingMemory).toBeDefined();
    expect(cfg.workingMemory.enabled).toBe(true);
    expect(cfg.workingMemory.scope).toBe('resource');
    expect(typeof cfg.workingMemory.template).toBe('string');
    expect(cfg.workingMemory.template).toMatch(/Recent Focus Areas/);
  });

  it('returns null when working_memory disabled and no other features (Mastra bug guard)', () => {
    const cfg = HealthCoachAgent.getMemoryConfig({
      agentConfigProjection: project({
          default: { memory: { working_memory: { enabled: false } } },
          overrides: {},
      }),
    });
    // With safe-state defaults, all features off → null (no Memory at all).
    expect(cfg).toBe(null);
  });

  it('honors per-agent overrides over defaults', () => {
    const cfg = HealthCoachAgent.getMemoryConfig({
      agentConfigProjection: project({
          default: { memory: { last_messages: 50 } },
          overrides: { 'health-coach': { memory: { last_messages: 200 } } },
      }),
    });
    expect(cfg.lastMessages).toBe(200);
  });

  it('returns null when no configService (safe-state default; Mastra bug guard)', () => {
    const cfg = HealthCoachAgent.getMemoryConfig({ agentConfigProjection: null });
    expect(cfg).toBe(null);
  });
});

describe('HealthCoachAgent.getDomainAdapters', () => {
  it('returns workout adapter when sessionService present', () => {
    const adapters = HealthCoachAgent.getDomainAdapters({
      sessionService: { listSessionsInRange: vi.fn() },
      householdId: 'default',
    });
    expect(adapters.workout).toBeDefined();
    expect(typeof adapters.workout.list).toBe('function');
  });

  it('returns null workout adapter when sessionService is missing', () => {
    const adapters = HealthCoachAgent.getDomainAdapters({
      householdId: 'default',
    });
    expect(adapters.workout).toBe(null);
  });

  it('returns null meal adapter when foodLogStore is missing', () => {
    const adapters = HealthCoachAgent.getDomainAdapters({
      sessionService: { listSessionsInRange: vi.fn() },
      householdId: 'default',
      defaultUserId: 'kc',
    });
    expect(adapters.meal).toBe(null);
  });

  it('returns meal adapter when foodLogStore present (constructs FoodLogService inline)', () => {
    const adapters = HealthCoachAgent.getDomainAdapters({
      sessionService: { listSessionsInRange: vi.fn() },
      foodLogStore: { findAll: vi.fn(), findById: vi.fn() },
      householdId: 'default',
      defaultUserId: 'kc',
    });
    expect(adapters.meal).toBeDefined();
    expect(typeof adapters.meal.list).toBe('function');
  });

  it('returns weigh_in adapter when healthService present', () => {
    const adapters = HealthCoachAgent.getDomainAdapters({
      sessionService: { listSessionsInRange: vi.fn() },
      healthService: { getHealthForRange: vi.fn() },
      householdId: 'default',
      defaultUserId: 'kc',
    });
    expect(adapters.weigh_in).toBeDefined();
  });
});

describe('HealthCoachAgent.getBaselineService', () => {
  it('returns a PersonalBaselineService when adapters and workspace repository are given', () => {
    const adapters = { workout: { list: vi.fn() } };
    const workspaceRepository = {
      getHealthProfile: vi.fn(), getBaselines: vi.fn(), saveBaselines: vi.fn(), saveDashboard: vi.fn(),
      getGoals: vi.fn(), getProgramState: vi.fn(), saveProgramState: vi.fn(),
      readAdminConfigDocument: vi.fn(), saveAdminConfigDocument: vi.fn(), listRecentFitnessProgress: vi.fn(),
    };
    const svc = HealthCoachAgent.getBaselineService({ adapters, workspaceRepository });
    expect(svc).toBeDefined();
    expect(typeof svc.getBaselines).toBe('function');
  });

  it('returns null when workspace repository is missing', () => {
    const svc = HealthCoachAgent.getBaselineService({ adapters: { workout: {} } });
    expect(svc).toBe(null);
  });

  it('returns null when adapters missing', () => {
    const svc = HealthCoachAgent.getBaselineService({ workspaceRepository: {} });
    expect(svc).toBe(null);
  });
});

describe('HealthCoachAgent.getUserModelService', () => {
  it('returns a UserModelService when both deps present', () => {
    const svc = HealthCoachAgent.getUserModelService({
      personalConstantsService: { get: vi.fn() },
      baselineService: { getBaselines: vi.fn() },
    });
    expect(svc).toBeDefined();
    expect(typeof svc.composeContext).toBe('function');
  });

  it('returns null when personalConstantsService missing', () => {
    const svc = HealthCoachAgent.getUserModelService({
      baselineService: { getBaselines: vi.fn() },
    });
    expect(svc).toBe(null);
  });

  it('returns null when baselineService missing', () => {
    const svc = HealthCoachAgent.getUserModelService({
      personalConstantsService: { get: vi.fn() },
    });
    expect(svc).toBe(null);
  });
});

// @vitest-environment node
// __backend/tests/unit/agents/health-coach/DashboardToolFactory.test.mjs

import { describe, it, beforeEach } from 'vitest';
import assert from 'node:assert';
import { DashboardToolFactory } from "../../../../../__app_modules/wellness/health/server/application/agents/health-coach/tools/DashboardToolFactory.mjs";
import { DataServiceHealthCoachWorkspaceRepository } from "../../../../../__app_modules/wellness/health/server/adapters/agents/health-coach/DataServiceHealthCoachWorkspaceRepository.mjs";

describe('DashboardToolFactory', () => {
  let factory;
  let mockDataService;
  let mockHealthStore;

  beforeEach(() => {
    mockDataService = {
      user: {
        read: (path, userId) => {
          if (path.includes('goals')) {
            return { weight: { target_lbs: 175 }, nutrition: { daily_calories: 2200, daily_protein: 145 } };
          }
          return null;
        },
        write: () => true,
        writeAtomic: async () => true,
        readStrictEntry: () => null,
      },
    };

    mockHealthStore = {
      loadCoachingData: async () => ({}),
      saveCoachingData: async () => {},
    };

    // The factory reads and writes through the workspace repository port; the
    // real DataService-backed repository is composed here (as in
    // health/server/composition/coaching.mjs) so the paths it writes are real.
    const workspaceRepository = new DataServiceHealthCoachWorkspaceRepository({ dataService: mockDataService });
    factory = new DashboardToolFactory({ workspaceRepository, healthStore: mockHealthStore, logger: { warn() {} } });
  });

  describe('createTools', () => {
    it('should return 3 tools', () => {
      const tools = factory.createTools();
      assert.strictEqual(tools.length, 3);

      const names = tools.map(t => t.name);
      assert.ok(names.includes('write_dashboard'));
      assert.ok(names.includes('get_user_goals'));
      assert.ok(names.includes('log_coaching_note'));
    });
  });

  describe('write_dashboard', () => {
    it('should write dashboard data via DataService', async () => {
      let writtenPath, writtenData, writtenUser;
      mockDataService.user.writeAtomic = async (path, data, userId) => {
        writtenPath = path;
        writtenData = data;
        writtenUser = userId;
        return true;
      };

      const tools = factory.createTools();
      const tool = tools.find(t => t.name === 'write_dashboard');
      const dashboard = { generated_at: '2026-02-14T04:00:00Z', curated: {}, coach: { briefing: 'hi' } };

      const result = await tool.execute({ userId: 'user_1', date: '2026-02-14', dashboard });

      assert.ok(result.success);
      assert.strictEqual(result.path, 'health-dashboard/2026-02-14');
      assert.strictEqual(writtenPath, 'health-dashboard/2026-02-14');
      assert.strictEqual(writtenUser, 'user_1');
      assert.strictEqual(writtenData.generated_at, '2026-02-14T04:00:00Z');
    });
  });

  describe('get_user_goals', () => {
    it('should return goals from DataService', async () => {
      const tools = factory.createTools();
      const tool = tools.find(t => t.name === 'get_user_goals');
      const result = await tool.execute({ userId: 'user_1' });

      assert.ok(result.goals);
      assert.strictEqual(result.goals.weight.target_lbs, 175);
    });

    // An EMPTY OBJECT, not null. The tool normalises a missing record with
    // `|| {}` so the nutrition-profile enrichment below it has something to
    // write into; null would have to be re-checked at every use site.
    it('returns empty goals when none are set', async () => {
      mockDataService.user.read = () => null;
      const tools = factory.createTools();
      const tool = tools.find(t => t.name === 'get_user_goals');
      const result = await tool.execute({ userId: 'user_1' });

      assert.deepStrictEqual(result.goals, {});
    });
  });

  describe('log_coaching_note', () => {
    it('should save coaching note via healthStore', async () => {
      let savedData;
      mockHealthStore.saveCoachingData = async (userId, data) => { savedData = data; };

      const tools = factory.createTools();
      const tool = tools.find(t => t.name === 'log_coaching_note');
      const result = await tool.execute({
        userId: 'user_1',
        date: '2026-02-14',
        note: { type: 'observation', text: 'Consistent workout pattern this week' },
      });

      assert.ok(result.success);
      assert.strictEqual(savedData['2026-02-14'].length, 1);
      assert.strictEqual(savedData['2026-02-14'][0].text, 'Consistent workout pattern this week');
    });
  });
});

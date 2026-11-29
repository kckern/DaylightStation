// @vitest-environment node
// __backend/tests/unit/agents/health-coach/FitnessContentToolFactory.test.mjs

import { describe, it, beforeEach } from 'vitest';
import assert from 'node:assert';
import { FitnessContentToolFactory } from "../../../../../__app_modules/wellness/health/server/application/agents/health-coach/tools/FitnessContentToolFactory.mjs";

describe('FitnessContentToolFactory', () => {
  let factory;
  let mockFitnessPlayableService;
  let mockWorkspaceRepository;

  const sampleEpisodes = {
    containerItem: { title: 'P90X' },
    items: [
      { id: 'plex:101', title: 'Chest & Back', duration: 3600, watchProgress: 100, source: 'plex' },
      { id: 'plex:102', title: 'Plyometrics', duration: 3540, watchProgress: 0, source: 'plex' },
      { id: 'plex:103', title: 'Shoulders & Arms', duration: 3600, watchProgress: 0, source: 'plex' },
    ],
  };

  beforeEach(() => {
    mockFitnessPlayableService = {
      getPlayableEpisodes: async (showId) => sampleEpisodes,
    };

    // Program state lives behind the agent workspace repository (it used to be
    // read/written through DataService paths directly).
    mockWorkspaceRepository = {
      getProgramState: () => ({ program: { id: 'p90x', content_source: 'plex:12345', current_day: 23, status: 'active' } }),
      saveProgramState: async () => {},
    };

    factory = new FitnessContentToolFactory({
      fitnessPlayableService: mockFitnessPlayableService,
      workspaceRepository: mockWorkspaceRepository,
    });
  });

  describe('createTools', () => {
    // Names, not a count. The factory grew to five (browse_fitness_catalog and
    // get_recently_watched_fitness were added); a bare `length === 3` failed
    // without saying which tool appeared or vanished.
    it('exposes its full tool surface', () => {
      const names = factory.createTools().map(t => t.name).sort();
      assert.deepStrictEqual(names, [
        'browse_fitness_catalog',
        'get_fitness_content',
        'get_program_state',
        'get_recently_watched_fitness',
        'update_program_state',
      ]);
    });
  });

  describe('get_fitness_content', () => {
    it('should return episodes for a show', async () => {
      const tools = factory.createTools();
      const tool = tools.find(t => t.name === 'get_fitness_content');
      const result = await tool.execute({ showId: '12345' });

      assert.ok(result.show);
      assert.ok(Array.isArray(result.episodes));
      assert.strictEqual(result.episodes.length, 3);
      assert.ok(result.episodes[0].id);
      assert.ok(result.episodes[0].title);
    });
  });

  describe('get_program_state', () => {
    it('should return program state from datastore', async () => {
      const tools = factory.createTools();
      const tool = tools.find(t => t.name === 'get_program_state');
      const result = await tool.execute({ userId: 'user_1' });

      assert.ok(result.program);
      assert.strictEqual(result.program.id, 'p90x');
      assert.strictEqual(result.program.status, 'active');
    });

    it('should return null program when no state exists', async () => {
      mockWorkspaceRepository.getProgramState = () => null;
      const tools = factory.createTools();
      const tool = tools.find(t => t.name === 'get_program_state');
      const result = await tool.execute({ userId: 'user_1' });

      assert.strictEqual(result.program, null);
    });
  });

  describe('update_program_state', () => {
    it('should save state via the workspace repository', async () => {
      let writtenUser, writtenData;
      mockWorkspaceRepository.saveProgramState = async (userId, data) => {
        writtenUser = userId;
        writtenData = data;
      };

      const tools = factory.createTools();
      const tool = tools.find(t => t.name === 'update_program_state');
      const result = await tool.execute({
        userId: 'user_1',
        state: { program: { id: 'p90x', current_day: 24, status: 'active' } },
      });

      assert.ok(result.success);
      assert.strictEqual(writtenUser, 'user_1');
      assert.strictEqual(writtenData.program.current_day, 24);
    });
  });
});

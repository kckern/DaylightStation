// @vitest-environment node
// __backend/tests/unit/agents/framework/YamlWorkingMemoryAdapter.test.mjs

import { describe, it, beforeEach } from 'vitest';
import assert from 'node:assert';
import { YamlWorkingMemoryAdapter } from "../../../../../__capabilities/agent-runtime/server/adapters/YamlWorkingMemoryAdapter.mjs";
import { WorkingMemoryRepository } from "../../../../../__capabilities/agent-runtime/server/application/framework/WorkingMemoryRepository.mjs";

describe('YamlWorkingMemoryAdapter', () => {
  let adapter;
  let mockDataService;
  let storedData;
  let repository;

  beforeEach(() => {
    storedData = {};

    mockDataService = {
      user: {
        read(relativePath, username) {
          return storedData[`${username}:${relativePath}`] || null;
        },
        write(relativePath, data, username) {
          storedData[`${username}:${relativePath}`] = data;
          return true;
        },
      },
    };

    adapter = new YamlWorkingMemoryAdapter({ dataService: mockDataService, logger: { info() {} } });
    // The adapter is a plain-record store; hydration and pruning belong to the
    // repository composed over it (agent-runtime/server/composition.mjs).
    repository = new WorkingMemoryRepository({ recordStore: adapter });
  });

  describe('loadRecord / saveRecord', () => {
    it('returns null when no file exists', async () => {
      assert.strictEqual(await adapter.loadRecord('health-coach', 'kevin'), null);
    });

    it('returns the stored record as written, at the per-agent path', async () => {
      const record = { k: { value: 'v', createdAt: 1, expiresAt: null } };
      await adapter.saveRecord('health-coach', 'kevin', record);
      assert.deepStrictEqual(storedData['kevin:agents/health-coach/working-memory'], record);
      assert.deepStrictEqual(await adapter.loadRecord('health-coach', 'kevin'), record);
    });
  });

  describe('load', () => {
    it('should return empty WorkingMemoryState when no file exists', async () => {
      const state = await repository.load('health-coach', 'kevin');
      assert.deepStrictEqual(state.getAll(), {});
    });

    it('should hydrate state from stored data', async () => {
      storedData['kevin:agents/health-coach/working-memory'] = {
        coaching_style: {
          value: 'direct feedback',
          createdAt: Date.now(),
          expiresAt: null,
        },
      };

      const state = await repository.load('health-coach', 'kevin');
      assert.strictEqual(state.get('coaching_style'), 'direct feedback');
    });

    it('should prune expired entries on load', async () => {
      storedData['kevin:agents/health-coach/working-memory'] = {
        expired_item: {
          value: 'gone',
          createdAt: Date.now() - 120000,
          expiresAt: Date.now() - 60000,
        },
        alive_item: {
          value: 'here',
          createdAt: Date.now(),
          expiresAt: null,
        },
      };

      const state = await repository.load('health-coach', 'kevin');
      assert.strictEqual(state.get('expired_item'), undefined);
      assert.strictEqual(state.get('alive_item'), 'here');
    });
  });

  describe('save', () => {
    it('should persist state via DataService', async () => {
      const state = await repository.load('health-coach', 'kevin');
      state.set('my_key', 'my_value');

      await repository.save('health-coach', 'kevin', state);

      const saved = storedData['kevin:agents/health-coach/working-memory'];
      assert.ok(saved);
      assert.strictEqual(saved.my_key.value, 'my_value');
    });
  });

  describe('constructor', () => {
    it('should throw if dataService is not provided', () => {
      assert.throws(
        () => new YamlWorkingMemoryAdapter({}),
        /dataService is required/
      );
    });
  });
});

import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * The read stage timer (`application/readStages.mjs`) on AsyncLocalStorage.
 * `run` opens one scope around a cold day-read compute; `stage` calls anywhere
 * beneath it (however deep, sync or async) add to that scope's per-name totals;
 * when the scope settles one `school.day-read.cold-stages` line is logged.
 * Concurrent scopes each keep their own store.
 */
export function createAsyncReadStageTimer({
  logger = null, now = () => performance.now(), infoAtMs = 100,
} = {}) {
  const als = new AsyncLocalStorage();

  const finish = (store, failed) => {
    const totalMs = Math.round(now() - store.startedAt);
    const stages = {};
    for (const [name, s] of store.stages) stages[name] = { ms: Math.round(s.ms), n: s.n };
    const level = totalMs >= infoAtMs ? 'info' : 'debug';
    logger?.[level]?.('school.day-read.cold-stages', {
      read: store.meta.read, learnerId: store.meta.learnerId, key: store.meta.key,
      totalMs, failed, stages,
    });
  };

  const record = (store, name, startedAt) => {
    const s = store.stages.get(name) ?? { ms: 0, n: 0 };
    s.ms += now() - startedAt;
    s.n += 1;
    store.stages.set(name, s);
  };

  return {
    run(meta, fn) {
      if (als.getStore()) return fn();
      const store = { meta, startedAt: now(), stages: new Map() };
      return als.run(store, async () => {
        try {
          const result = await fn();
          finish(store, false);
          return result;
        } catch (error) {
          finish(store, true);
          throw error;
        }
      });
    },

    stage(name, fn) {
      const store = als.getStore();
      if (!store) return fn();
      const startedAt = now();
      let result;
      try {
        result = fn();
      } catch (error) {
        record(store, name, startedAt);
        throw error;
      }
      if (typeof result?.then !== 'function') {
        record(store, name, startedAt);
        return result;
      }
      return result.then(
        (value) => { record(store, name, startedAt); return value; },
        (error) => { record(store, name, startedAt); throw error; },
      );
    },
  };
}

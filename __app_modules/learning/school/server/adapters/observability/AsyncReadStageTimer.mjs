import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * The read stage timer (`application/readStages.mjs`) on AsyncLocalStorage.
 * `run` opens one scope around a cold day-read compute; `stage` calls anywhere
 * beneath it (however deep, sync or async) add to that scope's per-name totals;
 * when the scope settles one `school.day-read.cold-stages` line is logged.
 * Concurrent scopes each keep their own store.
 *
 * The line also carries `uptimeS` (how long the process had been up when the
 * scope opened: reads in the first minutes after a deploy are cold
 * everywhere) and `cpuMs` (the CPU the whole process used while the scope
 * ran, every concurrent read included). `cpuMs` well below `totalMs` means
 * the read mostly waited (on I/O, or on a host with no CPU to give); close to
 * it means the process was busy, and with several scopes at once their stage
 * times read alike because each waited on the same busy event loop.
 */
export function createAsyncReadStageTimer({
  logger = null, now = () => performance.now(), infoAtMs = 100,
  uptime = () => process.uptime(), cpuUsage = (prev) => process.cpuUsage(prev),
} = {}) {
  const safely = (fn) => { try { return fn(); } catch { return null; } };
  const als = new AsyncLocalStorage();

  // Observability never changes a read's outcome: a logger (or clock) that
  // throws is swallowed here, so the read's own value or error stands.
  const finish = (store, failed) => {
    // Done before anything can throw: work the scope started but did not wait
    // for keeps its async context, and must neither add to a line already
    // logged nor join it as a nested run (M5).
    store.done = true;
    try {
      const totalMs = Math.round(now() - store.startedAt);
      const stages = {};
      for (const [name, s] of store.stages) stages[name] = { ms: Math.round(s.ms), n: s.n };
      const level = totalMs >= infoAtMs ? 'info' : 'debug';
      const cpu = store.cpuAtStart ? safely(() => cpuUsage(store.cpuAtStart)) : null;
      logger?.[level]?.('school.day-read.cold-stages', {
        read: store.meta.read, learnerId: store.meta.learnerId, key: store.meta.key,
        totalMs, failed, stages,
        uptimeS: Number.isFinite(store.uptimeAtStart) ? Math.round(store.uptimeAtStart) : null,
        cpuMs: cpu ? Math.round((cpu.user + cpu.system) / 1000) : null,
      });
    } catch { /* see above */ }
  };

  // The live scope, or null: a finished one counts as absent.
  const current = () => {
    const store = als.getStore();
    return store && !store.done ? store : null;
  };

  const record = (store, name, startedAt) => {
    const s = store.stages.get(name) ?? { ms: 0, n: 0 };
    s.ms += now() - startedAt;
    s.n += 1;
    store.stages.set(name, s);
  };

  return {
    run(meta, fn) {
      if (current()) return fn();
      const store = {
        meta, startedAt: now(), stages: new Map(),
        uptimeAtStart: safely(uptime), cpuAtStart: safely(() => cpuUsage()),
      };
      return als.run(store, async () => {
        let result;
        try {
          result = await fn();
        } catch (error) {
          finish(store, true);
          throw error;
        }
        finish(store, false);
        return result;
      });
    },

    // The live scope's memo, or null outside a scope (and in work a scope left
    // running after it settled). Lets a store share one expensive read across
    // the calls of ONE cold compute; it dies with the scope. What a store keys
    // in it, and what makes an entry stale, is the store's to decide.
    scopeMemo() {
      const store = current();
      if (!store) return null;
      store.memo ??= new Map();
      return store.memo;
    },

    stage(name, fn) {
      const store = current();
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

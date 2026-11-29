import { it, expect, vi } from 'vitest';

// The fitness API is built before the state-gates producer exists (the
// producer is installed on `dependencies` later in bootstrap). The router's
// onSessionsChanged must therefore read the producer at call time, not capture
// it at construction. Build the real runtime and drive the callback the router
// was handed.
const routerArgs = vi.hoisted(() => ({ current: null }));
vi.mock('../../../../__app_modules/wellness/fitness/server/composition/fitnessApi.mjs', () => ({
  createFitnessApiRouter: (args) => { routerArgs.current = args; return {}; },
}));

const { createFitnessApiRuntime } = await import('../../../../__app_modules/wellness/fitness/server/composition/api-runtime.mjs');

const logger = { info() {}, warn() {}, error() {}, debug() {}, child() { return logger; } };

it('M3 composition: sessions changed reaches the producer installed after API construction', async () => {
  const dependencies = {
    configService: {
      getSystemAuth: () => null, // no Strava: the enrichment branch is skipped
      getHouseholdPath: (p) => `/nonexistent/${p}`,
      getDataDir: () => '/nonexistent',
      getAppConfig: () => ({}),
    },
    rootLogger: logger,
    v1Routers: {},
    eventBus: { publish() {}, broadcast() {}, subscribe() { return () => {}; }, on() {}, onClientMessage() { return () => {}; } },
    loadFitnessConfig: () => ({}),
    householdId: 'home',
    exerciseLibrary: {},
    contentServices: { contentQueryService: {} },
    hardwareAdapters: { printerRegistry: null },
  };

  await createFitnessApiRuntime(dependencies);
  const notify = routerArgs.current?.onSessionsChanged;
  expect(notify).toBeTypeOf('function');

  const received = [];
  notify({ beforeInstallation: true }); // no producer yet: must not throw
  dependencies.fitnessStateGatesProducer = { requestReconcile(change) { received.push(change); } };
  const change = { sessionId: 'synthetic-session', event: 'saved' };
  notify(change);
  expect(received).toEqual([change]);
  dependencies.fitnessStateGatesProducer = null;
  notify({ afterRemoval: true });
  expect(received).toEqual([change]);
});

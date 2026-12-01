import { describe, expect, it, vi } from 'vitest';
import { FitnessCourseCurriculumCatalog } from "../../../../__app_modules/learning/school/server/application/FitnessCourseCurriculumCatalog.mjs";
import { CurriculumAccess } from "../../../../__app_modules/learning/school/server/application/CurriculumAccess.mjs";

const authored = {
  schema: 'school.fitness-course/v1', work: 'bike-basics', title: 'Bike Basics', subject: 'skills',
  source: { adapter: 'plex', showId: '700' },
};
const source = { items: [{ id: '101', title: 'Ride', duration: 600 }] };

const base = () => ({
  listWorks: vi.fn(async () => ({ items: [{ id: 'skills/bike-basics', subject: 'skills', work: 'bike-basics', raw: authored }], errors: [] })),
  listUnits: vi.fn(async () => ({ items: [], errors: [] })),
  listDocuments: vi.fn(async () => ({ items: [], errors: [] })),
  listManifests: vi.fn(async () => ({ items: [], errors: [] })),
  getDocument: vi.fn(), getManifest: vi.fn(),
});

describe('FitnessCourseCurriculumCatalog', () => {
  it('projects a provider show into the ordinary School work/unit catalog and saves last-known-good state', async () => {
    const snapshots = { get: vi.fn(), put: vi.fn(async () => {}) };
    const catalog = new FitnessCourseCurriculumCatalog({
      baseCatalog: base(), sourceProvider: { getPlayableEpisodes: vi.fn(async () => source) },
      projectionStore: snapshots, clock: () => 1,
    });
    const [works, units] = await Promise.all([catalog.listWorks(), catalog.listUnits()]);
    expect(works.items[0].raw).toMatchObject({ work: 'bike-basics', medium: 'app' });
    expect(units.items[0].raw).toMatchObject({ unitId: 'bike-basics.101', activity: { provider: 'fitness' } });
    expect(snapshots.put).toHaveBeenCalledWith('bike-basics', expect.objectContaining({ courseRevision: expect.any(String) }));
  });

  it('uses the last-known-good projection during a Fitness source outage', async () => {
    const healthySnapshots = { get: vi.fn(), put: vi.fn(async (_work, projection) => { healthySnapshots.saved = projection; }) };
    const healthy = new FitnessCourseCurriculumCatalog({
      baseCatalog: base(), sourceProvider: { getPlayableEpisodes: vi.fn(async () => source) },
      projectionStore: healthySnapshots, clock: () => 1,
    });
    await healthy.listUnits();

    const catalog = new FitnessCourseCurriculumCatalog({
      baseCatalog: base(), sourceProvider: { getPlayableEpisodes: vi.fn(async () => { throw new Error('Plex offline'); }) },
      projectionStore: { get: vi.fn(async () => healthySnapshots.saved) }, clock: () => 1,
      logger: { info: vi.fn(), warn: vi.fn() },
    });
    const units = await catalog.listUnits();
    expect(units.errors).toEqual([]);
    expect(units.items[0].raw.unitId).toBe('bike-basics.101');
  });

  it('reports an unavailable authored course when neither provider nor snapshot can supply it', async () => {
    const catalog = new FitnessCourseCurriculumCatalog({
      baseCatalog: base(), sourceProvider: null, projectionStore: { get: vi.fn(async () => null) }, clock: () => 1,
      logger: { info: vi.fn(), warn: vi.fn() },
    });
    const works = await catalog.listWorks();
    expect(works.items).toEqual([]);
    expect(works.errors[0]).toMatch(/Fitness course unavailable/);
  });

  describe('catalogSignature', () => {
    const quiet = { info: vi.fn(), warn: vi.fn() };
    const signed = (state) => ({ ...base(), catalogSignature: vi.fn(async () => state.signature) });

    it('curriculum reuse works through the fitness course wrapper', async () => {
      const state = { signature: 'base-1', now: 0 };
      const baseCatalog = signed(state);
      const episodes = vi.fn(async () => source);
      const catalog = new FitnessCourseCurriculumCatalog({
        baseCatalog, sourceProvider: { getPlayableEpisodes: episodes },
        clock: () => state.now, logger: quiet,
      });
      const curriculum = new CurriculumAccess({ catalog, clock: () => state.now, logger: quiet });

      expect(await curriculum.getWork('skills/bike-basics')).toMatchObject({ work: 'bike-basics' });
      for (let i = 1; i <= 3; i += 1) {
        state.now = i * 20_000; // past both 15 s TTLs
        // eslint-disable-next-line no-await-in-loop
        expect(await curriculum.getWork('skills/bike-basics')).toMatchObject({ work: 'bike-basics' });
      }
      expect(curriculum.stats().reused).toBeGreaterThan(0);
      expect(curriculum.stats().loads).toBe(1);
      // The base tree was read once: an unchanged base is never re-listed just
      // to fingerprint the projection.
      expect(baseCatalog.listWorks).toHaveBeenCalledTimes(1);
      // ...but the Fitness source is asked again every TTL, so a new episode is
      // seen without a base-file change.
      expect(episodes.mock.calls.length).toBeGreaterThan(1);
    });

    it('a change in the projected course data changes the signature', async () => {
      const state = { signature: 'base-1', now: 0, source };
      const catalog = new FitnessCourseCurriculumCatalog({
        baseCatalog: signed(state), sourceProvider: { getPlayableEpisodes: vi.fn(async () => state.source) },
        clock: () => state.now, logger: quiet,
      });
      const first = await catalog.catalogSignature();
      expect(first).toEqual(expect.any(String));
      state.now = 20_000;
      expect(await catalog.catalogSignature()).toBe(first);

      // A new episode in the show: no base file changed.
      state.source = { items: [...source.items, { id: '102', title: 'Climb', duration: 900 }] };
      state.now = 40_000;
      const second = await catalog.catalogSignature();
      expect(second).not.toBe(first);

      // A retitled episode changes the units too (courseRevision alone would miss it).
      state.source = { items: [{ id: '101', title: 'Ride (new)', duration: 600 }, state.source.items[1]] };
      state.now = 60_000;
      expect(await catalog.catalogSignature()).not.toBe(second);
    });

    it('a base change inside the TTL reloads the projection before signing', async () => {
      const state = { signature: 'base-1', now: 0 };
      const baseCatalog = signed(state);
      const catalog = new FitnessCourseCurriculumCatalog({
        baseCatalog, sourceProvider: { getPlayableEpisodes: vi.fn(async () => source) },
        clock: () => state.now, logger: quiet,
      });
      const first = await catalog.catalogSignature();
      state.signature = 'base-2';
      state.now = 1_000; // still inside the wrapper's own TTL
      expect(await catalog.catalogSignature()).not.toBe(first);
      expect(baseCatalog.listWorks).toHaveBeenCalledTimes(2);
    });

    it('is null when the base cannot sign', async () => {
      const catalog = new FitnessCourseCurriculumCatalog({
        baseCatalog: base(), sourceProvider: { getPlayableEpisodes: vi.fn(async () => source) },
        clock: () => 1, logger: quiet,
      });
      expect(await catalog.catalogSignature()).toBeNull();
      const nullBase = new FitnessCourseCurriculumCatalog({
        baseCatalog: signed({ signature: null }), sourceProvider: { getPlayableEpisodes: vi.fn(async () => source) },
        clock: () => 1, logger: quiet,
      });
      expect(await nullBase.catalogSignature()).toBeNull();
    });
  });
});

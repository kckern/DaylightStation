// Characterization test: the STORED YAML SHAPE of the food catalog must not
// change across the serialization-ownership migration (ops:docs/superpowers/plans/
// 2026-07-08-serialization-ownership-migration.md, phase 2 — nutrition group).
// It drives YamlFoodCatalogDatastore over an in-memory dataService stub and
// asserts the exact plain-object array written to the catalog file key.
// The prototype assertion is the load-bearing one: js-yaml/JSON round-trips
// only own enumerable properties, so an accidentally-persisted entity instance
// would still serialize its public fields — but the datastore contract is that
// it writes PLAIN objects (dehydrated), never entities. This test must pass
// BEFORE (entry.toJSON path) and AFTER (datastore #dehydrate path) the refactor.
import { describe, it, expect, beforeEach } from 'vitest';
import yaml from 'js-yaml';
import { YamlFoodCatalogDatastore } from "../../../../__app_modules/wellness/health/server/adapters/persistence/yaml/YamlFoodCatalogDatastore.mjs";
import { FoodCatalogEntry } from "../../../../__app_modules/wellness/health/server/domain/health/entities/FoodCatalogEntry.mjs";

const noopLogger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };
const USER = 'kckern';
const PATH = YamlFoodCatalogDatastore.CATALOG_PATH; // lifelog/nutrition/food_catalog

function makeDataService() {
  const files = new Map();
  return {
    files,
    user: {
      read: (rel, uid) => files.get(`${uid}:${rel}`) ?? null,
      write: (rel, data, uid) => { files.set(`${uid}:${rel}`, data); },
    },
  };
}

describe('food catalog stored YAML shape (characterization)', () => {
  let ds;
  let store;
  const stored = () => ds.files.get(`${USER}:${PATH}`);

  beforeEach(() => {
    ds = makeDataService();
    store = new YamlFoodCatalogDatastore({ dataService: ds, logger: noopLogger });
  });

  it('save() persists a plain-object entry with the exact catalog field shape', async () => {
    const entry = new FoodCatalogEntry({
      id: 'fc-1',
      name: 'Greek Yogurt',
      nutrients: { calories: 120, protein: 17, carbs: 7, fat: 0 },
      // catalog-density fix: the OBSERVATION RING is part of the stored shape.
      // `nutrients` above is now a materialized view of it — the derived
      // serving — and an entry with an empty ring writes the record it was
      // built with, unchanged. A field missing from #dehydrate is a field that
      // does not survive a restart, which is why it is pinned here.
      observations: [],
      source: 'manual',
      barcodeUpc: '012345678905',
      useCount: 3,
      lastUsed: '2026-07-08',
      createdAt: '2026-07-01T00:00:00.000Z',
    });

    await store.save(entry, USER);
    const arr = stored();

    expect(Array.isArray(arr)).toBe(true);
    expect(arr).toHaveLength(1);
    // Exact stored shape (order-independent via yaml.dump of a canonical object)
    // favorite field added to dehydrated shape in YamlFoodCatalogDatastore#dehydrate
    // icon added likewise (Task 7.3): the food's picture sticks to the CATALOG
    // entry, not to one row, so it has to survive the round-trip to disk. An
    // entry that never got one stores an explicit null, which is what "no
    // picture chosen" looks like — the row then renders the neutral glyph.
    expect(yaml.dump(arr[0])).toBe(yaml.dump({
      id: 'fc-1',
      name: 'Greek Yogurt',
      normalizedName: 'greek yogurt',
      nutrients: { calories: 120, protein: 17, carbs: 7, fat: 0 },
      baseGrams: null,
      microBasis: {},
      manualPortion: null,
      // catalog-density fix: the OBSERVATION RING is part of the stored shape.
      // `nutrients` above is now a materialized view of it — the derived
      // serving — and an entry with an empty ring writes the record it was
      // built with, unchanged. A field missing from #dehydrate is a field that
      // does not survive a restart, which is why it is pinned here.
      observations: [],
      source: 'manual',
      barcodeUpc: '012345678905',
      useCount: 3,
      // Task 9.1: per-bucket usage — what makes the add-combobox's
      // zero-keystroke list bucket-aware. An entry never recorded against a
      // bucket stores `{}`; the stored shape changed deliberately, like
      // `favorite` and `icon` before it.
      usageByBucket: {},
      favorite: false,
      icon: null,
      // The PINNED picture, distinct from `icon`: `icon` is whatever the entry
      // currently shows (inferred or set), `iconOverride` is the one a person
      // chose, and it outranks any later inference (FoodCatalogService, and
      // both UPC log paths, read it first). It has to survive a restart for
      // that choice to mean anything, so it is pinned here like the rest.
      iconOverride: null,
      // The product photo and label serving a barcode capture carried
      // (2026-09-23). Written as explicit nulls when unknown, so a quick-add of
      // a 325 ml shake can log 325 ml with its photo after a restart.
      photoRef: null,
      serving: null,
      lastUsed: '2026-07-08',
      createdAt: '2026-07-01T00:00:00.000Z',
    }));
    // The datastore must write a PLAIN object, never a FoodCatalogEntry instance.
    expect(Object.getPrototypeOf(arr[0])).toBe(Object.prototype);
  });

  it('round-trips through the datastore back into an equivalent entity', async () => {
    const entry = new FoodCatalogEntry({
      id: 'fc-2', name: 'Oats', nutrients: { calories: 150, protein: 5, carbs: 27, fat: 3 },
      lastUsed: '2026-07-08', createdAt: '2026-07-08T00:00:00.000Z',
    });
    await store.save(entry, USER);

    const loaded = await store.getById('fc-2', USER);
    expect(loaded).toBeInstanceOf(FoodCatalogEntry);
    expect(loaded.id).toBe('fc-2');
    expect(loaded.name).toBe('Oats');
    expect(loaded.nutrients).toEqual({ calories: 150, protein: 5, carbs: 27, fat: 3 });
    expect(loaded.matches('oats')).toBe(true);
  });

  // A field added to #dehydrate is easy to add DECORATIVELY — the service tests
  // run against an in-memory store and would pass either way. This one goes to
  // disk and back, so deleting `icon` from the dehydrator fails it.
  it("an entry's icon survives the round-trip to disk, so a food keeps its picture", async () => {
    const entry = new FoodCatalogEntry({
      id: 'fc-3', name: 'Fried Eggs', icon: 'fried-eggs',
      nutrients: { calories: 200, protein: 13, carbs: 1, fat: 15 },
      lastUsed: '2026-09-03', createdAt: '2026-09-03T00:00:00.000Z',
    });
    await store.save(entry, USER);
    expect(stored()[0].icon).toBe('fried-eggs');
    expect((await store.getById('fc-3', USER)).icon).toBe('fried-eggs');
  });
});

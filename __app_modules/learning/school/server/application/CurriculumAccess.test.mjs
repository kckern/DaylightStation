import { describe, expect, it } from 'vitest';
import { CurriculumAccess } from "./CurriculumAccess.mjs";

/**
 * A minimal, otherwise-valid unit: subject + provenance + a `review` free-form
 * reference (so the "must reference at least one of bank/document/media/review"
 * rule is satisfied without needing bank/document/manifest sets injected).
 */
const unit = (unitId, reviewState) => ({
  unitId,
  title: `Unit ${unitId}`,
  subject: 'math',
  review: 'parent checks work',
  provenance: { source: 'Test Source', reviewState },
});

function harness(units) {
  const logged = [];
  const logger = {
    warn: (event, data) => logged.push({ event, data }),
    info: () => {},
    error: () => {},
  };
  const catalog = {
    listUnits: async () => ({ items: units.map((raw) => ({ id: raw.unitId, raw })), errors: [] }),
    listDocuments: async () => ({ items: [], errors: [] }),
    listManifests: async () => ({ items: [], errors: [] }),
  };
  return { logged, curriculum: new CurriculumAccess({ catalog, logger }) };
}

describe('CurriculumAccess — drafts dropped from the publishable set', () => {
  it('logs a warn with the count and a truncated id sample of draft units dropped', async () => {
    const { logged, curriculum } = harness([
      unit('approved-1', 'approved'),
      unit('draft-1', 'draft'),
      unit('draft-2', 'draft'),
    ]);

    const units = await curriculum.listUnits();
    expect(units.map((u) => u.unitId)).toEqual(['approved-1']);

    const draftLogs = logged.filter((l) => l.event === 'school.curriculum.drafts-dropped');
    expect(draftLogs).toHaveLength(1);
    expect(draftLogs[0].data).toEqual({ count: 2, sampleIds: ['draft-1', 'draft-2'] });
  });

  it('does not log drafts-dropped when every unit is approved', async () => {
    const { logged, curriculum } = harness([unit('approved-1', 'approved')]);
    await curriculum.listUnits();
    expect(logged.filter((l) => l.event === 'school.curriculum.drafts-dropped')).toHaveLength(0);
  });

  it('carries the full count and a truncated (first ~10) id sample, never the whole array', async () => {
    const draftIds = Array.from({ length: 175 }, (_, i) => `draft-${i}`);
    const { logged, curriculum } = harness([
      unit('approved-1', 'approved'),
      ...draftIds.map((id) => unit(id, 'draft')),
    ]);

    await curriculum.listUnits();

    const draftLogs = logged.filter((l) => l.event === 'school.curriculum.drafts-dropped');
    expect(draftLogs).toHaveLength(1);
    expect(draftLogs[0].data.count).toBe(175);
    expect(draftLogs[0].data.sampleIds).toHaveLength(10);
    expect(draftLogs[0].data.sampleIds).toEqual(draftIds.slice(0, 10));
  });

  it('logs exactly ONE line across two consecutive loads when the dropped set is unchanged', async () => {
    const { logged, curriculum } = harness([
      unit('approved-1', 'approved'),
      unit('draft-1', 'draft'),
      unit('draft-2', 'draft'),
    ]);

    await curriculum.listUnits();
    curriculum.invalidate();
    await curriculum.listUnits();

    expect(logged.filter((l) => l.event === 'school.curriculum.drafts-dropped')).toHaveLength(1);
  });

  it('logs a new line immediately when the dropped set grows', async () => {
    const units = [
      unit('approved-1', 'approved'),
      unit('draft-1', 'draft'),
      unit('draft-2', 'draft'),
    ];
    const { logged, curriculum } = harness(units);

    await curriculum.listUnits();
    expect(logged.filter((l) => l.event === 'school.curriculum.drafts-dropped')).toHaveLength(1);

    units.push(unit('draft-3', 'draft'));
    curriculum.invalidate();
    await curriculum.listUnits();

    const draftLogs = logged.filter((l) => l.event === 'school.curriculum.drafts-dropped');
    expect(draftLogs).toHaveLength(2);
    expect(draftLogs[1].data.count).toBe(3);
  });
});

// The sentence ladder's poster lives at
// `<media>/school/programs/sentence-ladder/<corpus>/poster.jpg`, because the
// picture belongs to the corpus and a second language must bring its own. Both
// routers that serve it pass the corpus; this seam took one argument and
// dropped the other, so a poster that was on disk answered 404 and the card
// drew an empty panel. Nothing logged — a dropped parameter never does.
describe('CurriculumAccess — a program poster that belongs to one instance', () => {
  it('passes the instance id on rather than asking for the program-wide picture', async () => {
    const asked = [];
    const curriculum = new CurriculumAccess({
      catalog: {
        listUnits: async () => ({ items: [], errors: [] }),
        listDocuments: async () => ({ items: [], errors: [] }),
        listManifests: async () => ({ items: [], errors: [] }),
        getProgramPoster: async (programId, instanceId) => {
          asked.push([programId, instanceId]);
          return instanceId === 'glossika-korean' ? Buffer.from('jpeg') : null;
        },
      },
      logger: { warn: () => {}, info: () => {}, error: () => {} },
    });

    await expect(curriculum.getProgramPoster('sentence-ladder', 'glossika-korean'))
      .resolves.toEqual(Buffer.from('jpeg'));
    expect(asked).toEqual([['sentence-ladder', 'glossika-korean']]);
  });

  it('still asks for a program-wide picture when there is no instance', async () => {
    const asked = [];
    const curriculum = new CurriculumAccess({
      catalog: {
        listUnits: async () => ({ items: [], errors: [] }),
        listDocuments: async () => ({ items: [], errors: [] }),
        listManifests: async () => ({ items: [], errors: [] }),
        getProgramPoster: async (programId, instanceId) => { asked.push([programId, instanceId]); return null; },
      },
      logger: { warn: () => {}, info: () => {}, error: () => {} },
    });

    await expect(curriculum.getProgramPoster('book-log')).resolves.toBeNull();
    expect(asked).toEqual([['book-log', null]]);
  });
});

describe('CurriculumAccess — read stages', () => {
  it('a load is marked curriculum.load; a cached read marks nothing', async () => {
    const names = [];
    const stages = { run: (meta, fn) => fn(), stage: (name, fn) => { names.push(name); return fn(); } };
    const catalog = {
      listUnits: async () => ({ items: [], errors: [] }),
      listDocuments: async () => ({ items: [], errors: [] }),
      listManifests: async () => ({ items: [], errors: [] }),
    };
    const curriculum = new CurriculumAccess({
      catalog, stages, logger: { warn: () => {}, info: () => {}, error: () => {} },
    });
    await curriculum.listUnits();
    expect(names).toEqual(['curriculum.load']);
    await curriculum.listUnits();
    expect(names).toEqual(['curriculum.load']);
  });
});

describe('CurriculumAccess — snapshot reuse while the catalog is unchanged', () => {
  function rig({ signature = 'sig-1', bankIds = [] } = {}) {
    const state = { signature, bankIds, lists: 0, nowMs: 0, listGate: null };
    const catalog = {
      listUnits: async () => {
        state.lists += 1;
        if (state.listGate) await state.listGate;
        return { items: [{ id: 'u1', raw: unit('u1', 'approved') }], errors: [] };
      },
      listDocuments: async () => ({ items: [], errors: [] }),
      listManifests: async () => ({ items: [], errors: [] }),
      catalogSignature: async () => state.signature,
    };
    const curriculum = new CurriculumAccess({
      catalog, ttlMs: 100, clock: () => state.nowMs, bankIds: () => state.bankIds,
      logger: { warn: () => {}, info: () => {}, error: () => {} },
    });
    return { state, curriculum };
  }

  it('after the TTL an unchanged signature reuses the snapshot without listing', async () => {
    const { state, curriculum } = rig();
    await curriculum.listUnits();
    state.nowMs = 500;
    await curriculum.listUnits();
    expect(state.lists).toBe(1);
    expect(curriculum.stats()).toEqual({ reused: 1, loads: 1 });
    state.nowMs = 550; // reuse refreshed the clock
    await curriculum.listUnits();
    expect(curriculum.stats().reused).toBe(1);
  });

  it('a changed signature reloads', async () => {
    const { state, curriculum } = rig();
    await curriculum.listUnits();
    state.nowMs = 500; state.signature = 'sig-2';
    await curriculum.listUnits();
    expect(state.lists).toBe(2);
  });

  it('a null signature reloads', async () => {
    const { state, curriculum } = rig({ signature: null });
    await curriculum.listUnits();
    state.nowMs = 500;
    await curriculum.listUnits();
    expect(state.lists).toBe(2);
  });

  it('a new bank id reloads even with the same signature', async () => {
    const { state, curriculum } = rig();
    await curriculum.listUnits();
    state.nowMs = 500; state.bankIds = ['b1'];
    await curriculum.listUnits();
    expect(state.lists).toBe(2);
  });

  it('a change during load is seen next time', async () => {
    const { state, curriculum } = rig();
    let release; state.listGate = new Promise((r) => { release = r; });
    const first = curriculum.listUnits();
    await new Promise((r) => setTimeout(r, 5));
    state.signature = 'sig-2'; // edit lands while listUnits is pending
    release(); await first;
    state.listGate = null; state.nowMs = 500;
    await curriculum.listUnits();
    expect(state.lists).toBe(2);
  });

  it('invalidate forces a reload', async () => {
    const { state, curriculum } = rig();
    await curriculum.listUnits();
    curriculum.invalidate(); state.nowMs = 10;
    await curriculum.listUnits();
    expect(state.lists).toBe(2);
  });

  it('an invalidate during a signature check forces a load', async () => {
    const state = { lists: 0, gate: null, nowMs: 0 };
    const catalog = {
      listUnits: async () => { state.lists += 1; return { items: [{ id: 'u1', raw: unit('u1', 'approved') }], errors: [] }; },
      listDocuments: async () => ({ items: [], errors: [] }),
      listManifests: async () => ({ items: [], errors: [] }),
      catalogSignature: async () => { if (state.gate) await state.gate; return 'same'; },
    };
    const curriculum = new CurriculumAccess({
      catalog, ttlMs: 100, clock: () => state.nowMs,
      logger: { warn: () => {}, info: () => {}, error: () => {} },
    });
    await curriculum.listUnits();
    expect(state.lists).toBe(1);
    state.nowMs = 500;
    let release; state.gate = new Promise((r) => { release = r; });
    const pending = curriculum.listUnits();
    await new Promise((r) => setTimeout(r, 5));
    curriculum.invalidate();
    release();
    await pending;
    expect(state.lists).toBe(2);
    expect(curriculum.stats().reused).toBe(0);
    state.gate = null;
    await curriculum.listUnits(); // fresh snapshot from the forced load, no further load
    expect(state.lists).toBe(2);
  });
});

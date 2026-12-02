import { describe, it, expect } from 'vitest';
import yaml from 'js-yaml';
import { buildRefinedEdl, anchorsFrom, refinedEdlName, refinedEdlNameOf, stripRefined } from './refinedEdl.mjs';

const edl = {
  contentId: 'plex:40417', title: 'Test Film', year: 1999, source: 'vidangel',
  sourceRef: { workId: 12, slug: 'test-film', tagSetId: 345 }, runtimeUnalteredSec: 6000, precision: 'second-approx',
  cues: [
    { id: 'a', type: 'mute', category: 'language/x', in: 100, out: 100, label: 'd*mn' },
    { id: 'b', type: 'skip', category: 'violence/x', in: 200, out: 210, label: 'A fight.' },
    { id: 'c', type: 'skip', category: 'sex/x', in: 300, out: 306, label: 'A sign.' },
    { id: 'd', type: 'skip', category: 'violence/x', in: 400, out: 404, label: 'Unsettled.' },
  ],
};
const sync = { scale: 1, offsetSec: 8 };
const cueOverrides = {
  a: { in: 108.123, out: 108.456, precision: 'ms', refine: { v: 1, part: '777', at: '2026-11-06', how: 'snap/snap' } },
  b: { in: 207.5, out: 219.25, precision: 'frame', frameIn: 4980, frameOut: 5261, segments: [{ in: 207.5, out: 210 }, { in: 212, out: 219.25 }],
    refine: { v: 1, part: '777', at: '2026-11-06', conf: 0.8 } },
  c: { in: 308, out: 312, precision: 'frame', frameIn: 7392, frameOut: 7487, regions: [{ in: 308, cells: [1, 2] }, { in: 310, cells: [2] }, { in: 312, cells: [] }],
    refine: { v: 1, part: '777', at: '2026-11-06' } },
  d: { disabled: true }, // manual, not refined
};

describe('buildRefinedEdl', () => {
  const out = buildRefinedEdl({ edl, cueOverrides, sync, anchors: [], at: '2026-11-06', refinedFrom: { fps: '24/1', startTime: 0 } });
  const byId = Object.fromEntries(out.cues.map((c) => [c.id, c]));

  it('drops the Plex id and puts cue times on the VidAngel clock', () => {
    expect(out.contentId).toBeUndefined();
    expect(out.timebase.clock).toBe('vidangel');
    expect(byId.a.in).toBeCloseTo(100.123, 6);
    expect(byId.a.out).toBeCloseTo(100.456, 6);
    expect(byId.a.precision).toBe('ms');
  });
  it('converts segments and region keyframes, and drops copy-specific frame numbers and part', () => {
    expect(byId.b.segments).toEqual([{ in: 199.5, out: 202 }, { in: 204, out: 211.25 }]);
    expect(byId.b.frameIn).toBeUndefined();
    expect(byId.b.refine.part).toBeUndefined();
    expect(byId.b.refine.conf).toBe(0.8);
    expect(byId.c.regions.map((k) => k.in)).toEqual([300, 302, 304]);
  });
  it('keeps unrefined cues as they are, marked approximate', () => {
    expect(byId.d).toMatchObject({ in: 400, out: 404 });
    expect(byId.d.precision).toBe('second-approx');
    expect(byId.d.refine).toBeUndefined();
  });
  it('records the reference copy and counts', () => {
    expect(out.timebase.refinedFrom).toMatchObject({ fps: '24/1', sync: { scale: 1, offsetSec: 8 } });
    expect(out.timebase.refinedCount).toBe(3);
  });
  it('rounds times to the millisecond', () => {
    const o = buildRefinedEdl({ edl, cueOverrides: { a: { ...cueOverrides.a, in: 108.12345678 } }, sync, at: '2026-11-06' });
    expect(o.cues.find((c) => c.id === 'a').in).toBe(100.123);
  });
});

describe('anchorsFrom', () => {
  const words = [
    { w: 'oh', s: 107.5, e: 107.8, seg: 3 }, { w: 'damn,', s: 108.1, e: 108.5, seg: 3 },
    { w: 'hell', s: 512.0, e: 512.3, seg: 9 },
  ];
  const segments = [{ id: 3, text: 'Oh damn, Doc.' }, { id: 9, text: 'What the hell?' }];
  const pairs = [{ x: 100, y: 108.1, wi: 1, id: 'a' }, { x: 500, y: 512.0, wi: 2, id: 'z' }];

  it('turns refined inlier words into anchors on the VidAngel clock with their line', () => {
    const anchors = anchorsFrom({ pairs, words, segments, sync, refinedById: { a: { in: 108.123 } } });
    expect(anchors).toEqual([{ t: 100.123, kind: 'word', text: 'damn', line: 'Oh damn, Doc.' }]);
  });
  it('skips words refine did not time precisely', () => {
    expect(anchorsFrom({ pairs, words, segments, sync, refinedById: {} })).toEqual([]);
  });
  it('drops pairs the sync does not explain', () => {
    const anchors = anchorsFrom({ pairs, words, segments, sync, refinedById: { a: { in: 108.1 }, z: { in: 512 } }, tol: 3 });
    expect(anchors.map((a) => a.text)).toEqual(['damn']); // 512 - 8 = 504, 4 s from the tag at 500
  });
});

describe('refinedEdlName', () => {
  it('names the file by VidAngel work and tag set', () => {
    expect(refinedEdlName(edl)).toBe('12-345.edl.yml');
  });
  it('refuses without a tag set', () => {
    expect(() => refinedEdlName({ sourceRef: { workId: 12 } })).toThrow();
  });
});

describe('stripRefined', () => {
  it('removes refined timing, keeps person-set keys and manual entries', () => {
    const { cueOverrides: o, removed } = stripRefined({
      a: { in: 1, out: 2, precision: 'ms', refine: { v: 1 } },
      b: { in: 3, out: 4, precision: 'frame', frameIn: 1, frameOut: 2, refine: { v: 1 }, effect: 'mute', nudgeMs: 20 },
      c: { in: 5, out: 6 }, // manual timing, no refine stamp
      d: { disabled: true },
    });
    expect(removed).toBe(2);
    expect(o).toEqual({ b: { effect: 'mute', nudgeMs: 20 }, c: { in: 5, out: 6 }, d: { disabled: true } });
  });
});

describe('buildRefinedEdl re-run safety (R7)', () => {
  const base = { edl, cueOverrides, sync, anchors: [{ t: 100.1, kind: 'word', text: 'x', line: 'l' }], at: '2026-11-06', refinedFrom: { fps: '24/1', startTime: 0 } };
  const first = buildRefinedEdl(base);
  const previous = {
    ...first,
    scenes: [{ id: 's1', in: 10, out: 20 }],
    sceneCalibration: { v: 1, gain: 0.5 },
    futureKey: { keep: 'me' },
    certification: { ...first.certification, level: 'parent', parent: { by: 'kc', at: '2026-11-05' } },
  };

  it('keeps scenes, sceneCalibration, parent sign-off and unknown keys from previous', () => {
    const out = buildRefinedEdl({ ...base, previous });
    expect(out.scenes).toEqual(previous.scenes);
    expect(out.sceneCalibration).toEqual(previous.sceneCalibration);
    expect(out.futureKey).toEqual({ keep: 'me' });
    expect(out.certification.parent).toEqual({ by: 'kc', at: '2026-11-05' });
  });

  it('a re-run with identical inputs is deep-equal to previous', () => {
    const out = buildRefinedEdl({ ...base, previous });
    expect(out).toEqual(previous);
  });

  it('a partial run keeps other cues refined data from previous when the override no longer holds it', () => {
    const onlyA = { a: cueOverrides.a };
    const out = buildRefinedEdl({ ...base, cueOverrides: onlyA, previous, partial: true });
    expect(out.cues).toEqual(previous.cues);
    expect(out.timebase.refinedCount).toBe(previous.timebase.refinedCount);
  });

  it('a partial run replaces only the re-measured cue and keeps earlier anchors', () => {
    const remeasured = { ...cueOverrides, a: { ...cueOverrides.a, in: 109, out: 109.3 } };
    const out = buildRefinedEdl({ ...base, cueOverrides: { a: remeasured.a }, anchors: [{ t: 101, kind: 'word', text: 'y', line: 'm' }], previous, partial: true });
    const byA = out.cues.find((c) => c.id === 'a');
    expect(byA.in).toBeCloseTo(101, 6);
    expect(out.cues.filter((c) => c.id !== 'a')).toEqual(previous.cues.filter((c) => c.id !== 'a'));
    expect(out.timebase.anchors.map((x) => x.t)).toEqual([100.1, 101]);
  });

  it('keeps previous key order, so a re-run dumps byte-identical YAML', () => {
    const { cues, ...rest } = previous;
    const ordered = { ...rest, cues }; // scenes etc. before cues
    const withTail = { ...previous }; delete withTail.scenes; withTail.scenes = previous.scenes; // scenes after cues
    for (const prev of [ordered, withTail]) {
      const out = buildRefinedEdl({ ...base, previous: prev });
      expect(Object.keys(out)).toEqual(Object.keys(prev));
      expect(yaml.dump(out)).toBe(yaml.dump(prev));
    }
  });

  it('fresh edl head fields win over stale previous ones', () => {
    const stale = { ...previous, title: 'Old Title', runtimeUnalteredSec: 1 };
    const out = buildRefinedEdl({ ...base, previous: stale });
    expect(out.title).toBe('Test Film');
    expect(out.runtimeUnalteredSec).toBe(6000);
    expect(out.scenes).toEqual(previous.scenes);
    expect(out.sceneCalibration).toEqual(previous.sceneCalibration);
    expect(out.futureKey).toEqual({ keep: 'me' });
    expect(out.certification.parent).toEqual({ by: 'kc', at: '2026-11-05' });
  });
});

describe('buildRefinedEdl: coarse-edge region cues', () => {
  const coarse = { regions: [{ in: 308, grid: 6, cells: [4] }, { in: 312, cells: [] }], refine: { v: 1, part: '777', at: '2026-11-06', edges: 'coarse' } };
  const mk = (over = {}) => buildRefinedEdl({ edl, sync, anchors: [], at: '2026-11-06', refinedFrom: {}, cueOverrides: { c: coarse }, ...over });

  it('keeps the cue\'s coarse times and gains the track on the VidAngel clock, not counted as refined', () => {
    const out = mk();
    const c = out.cues.find((x) => x.id === 'c');
    expect(c).toMatchObject({ in: 300, out: 306, precision: 'second-approx', refine: { edges: 'coarse' } });
    expect(c.refine.part).toBeUndefined();
    expect(c.regions).toEqual([{ in: 300, grid: 6, cells: [4] }, { in: 304, cells: [] }]);
    expect(out.timebase.refinedCount).toBe(0);
  });

  it('never replaces a cue previously refined at ms/frame', () => {
    const was = { id: 'c', type: 'skip', category: 'sex/x', in: 300.5, out: 305, precision: 'frame', refine: { v: 1, at: 'x' } };
    const out = mk({ previous: { cues: [was] } });
    expect(out.cues.find((x) => x.id === 'c')).toEqual(was);
  });
});

describe('buildRefinedEdl subjects (R6)', () => {
  const base = { edl, cueOverrides, sync, anchors: [], at: '2026-11-06' };
  it('writes the subject onto grouped cues', () => {
    const out = buildRefinedEdl({ ...base, subjects: { b: 'subject-b', c: 'subject-b' } });
    expect(out.cues.find((c) => c.id === 'b').subject).toBe('subject-b');
    expect(out.cues.find((c) => c.id === 'c').subject).toBe('subject-b');
    expect(out.cues.find((c) => c.id === 'a').subject).toBeUndefined();
  });
  it('a re-run keeps the previous subjects; null removes one', () => {
    const first = buildRefinedEdl({ ...base, subjects: { b: 'subject-b', c: 'subject-b' } });
    const again = buildRefinedEdl({ ...base, previous: first });
    expect(again.cues.find((c) => c.id === 'b').subject).toBe('subject-b');
    const cleared = buildRefinedEdl({ ...base, previous: first, subjects: { b: null, c: null } });
    expect(cleared.cues.find((c) => c.id === 'b').subject).toBeUndefined();
  });
});

describe('buildRefinedEdl: the refine kind reaches the shared EDL (R1)', () => {
  it('keeps kind in the stamp of refined and coarse-edge cues', () => {
    const ov = {
      a: { ...cueOverrides.a, refine: { ...cueOverrides.a.refine, kind: 'speech' } },
      c: { regions: [{ in: 308, grid: 6, cells: [4] }, { in: 312, cells: [] }], refine: { v: 1, part: '777', at: '2026-11-06', edges: 'coarse', kind: 'visual' } },
    };
    const out = buildRefinedEdl({ edl, cueOverrides: ov, sync, anchors: [], at: '2026-11-06', refinedFrom: {} });
    expect(out.cues.find((x) => x.id === 'a').refine).toMatchObject({ kind: 'speech' });
    expect(out.cues.find((x) => x.id === 'c').refine).toMatchObject({ kind: 'visual', edges: 'coarse' });
  });
});

describe('refinedEdlNameOf: one refined file per film, for any cue source', () => {
  it('names a VidAngel refined file by work and tag set, unchanged', () => {
    expect(refinedEdlNameOf({ source: 'vidangel', sourceRef: { workId: 677999, tagSetId: 50923 } })).toBe('677999-50923.edl.yml');
    expect(refinedEdlNameOf({ sourceRef: { workId: 5, tagSetId: 6 } })).toBe('5-6.edl.yml'); // old EDLs without `source`
  });
  it('names a VideoSkip refined file by its skip file', () => {
    expect(refinedEdlNameOf({ source: 'videoskip', sourceRef: { skipFileId: 362 } })).toBe('videoskip-362.edl.yml');
  });
  it('has no name for missing or unsafe ids, or another source', () => {
    for (const e of [null, {}, { source: 'videoskip', sourceRef: {} }, { source: 'videoskip', sourceRef: { skipFileId: '../x' } },
      { source: 'vidangel', sourceRef: { workId: 1 } }, { source: 'vidangel', sourceRef: { workId: '1/2', tagSetId: 3 } }, { source: 'mcf', sourceRef: { id: 3 } }]) {
      expect(refinedEdlNameOf(e)).toBeNull();
    }
    expect(() => refinedEdlName({ source: 'mcf' })).toThrow(/needs a source id/);
  });
  it('stamps the source clock', () => {
    const built = buildRefinedEdl({ edl: { source: 'videoskip', sourceRef: { skipFileId: 362 }, cues: [] }, cueOverrides: {}, sync: { scale: 1, offsetSec: 0 }, at: '2026-11-30' });
    expect(built.timebase.clock).toBe('videoskip');
    const va = buildRefinedEdl({ edl: { sourceRef: { workId: 1, tagSetId: 2 }, cues: [] }, cueOverrides: {}, sync: { scale: 1, offsetSec: 0 }, at: '2026-11-30' });
    expect(va.timebase.clock).toBe('vidangel');
  });
});

describe('refinedEdlNameOf edge cases (final review 2026-11-30)', () => {
  it('an empty source with both VidAngel ids is VidAngel, as buildRefinedEdl treats it', () => {
    expect(refinedEdlNameOf({ source: '', sourceRef: { workId: 1, tagSetId: 2 } })).toBe('1-2.edl.yml');
  });
  it('an id must be one number or digit string, not a list', () => {
    expect(refinedEdlNameOf({ source: 'videoskip', sourceRef: { skipFileId: [12] } })).toBeNull();
    expect(refinedEdlNameOf({ source: 'vidangel', sourceRef: { workId: [1], tagSetId: 2 } })).toBeNull();
  });
});


describe('refinedEdlNameOf: a subtitles cue list', () => {
  it('is named by its Plex rating key', () => {
    expect(refinedEdlNameOf({ source: 'subtitles', sourceRef: { ratingKey: '123' } })).toBe('subtitles-123.edl.yml');
    expect(refinedEdlNameOf({ source: 'subtitles', sourceRef: { ratingKey: 123 } })).toBe('subtitles-123.edl.yml');
    expect(refinedEdlName({ source: 'subtitles', sourceRef: { ratingKey: '123' } })).toBe('subtitles-123.edl.yml');
  });
  it('has no name for an unsafe or missing key', () => {
    expect(refinedEdlNameOf({ source: 'subtitles', sourceRef: { ratingKey: '../x' } })).toBeNull();
    expect(refinedEdlNameOf({ source: 'subtitles', sourceRef: {} })).toBeNull();
    expect(() => refinedEdlName({ source: 'subtitles', sourceRef: {} })).toThrow(/subtitles ratingKey/);
  });
});

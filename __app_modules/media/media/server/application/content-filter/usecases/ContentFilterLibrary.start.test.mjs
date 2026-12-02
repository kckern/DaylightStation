import { describe, it, expect, vi } from 'vitest';
import { ContentFilterLibrary } from './ContentFilterLibrary.mjs';

// Start a filter for a Plex film with no cue list (ops:docs/superpowers/specs/2026-11-30-content-filter-hand-added-parts-design.md).
const plexItems = [
  { ratingKey: 5, title: 'Heidi', year: 1937, duration: 5280000 },
  { ratingKey: 6, title: 'The Heiress', year: 1949, duration: 6900000 },
  { ratingKey: 7, title: 'Annie', year: 1982, duration: 7620000 },
];
const setup = () => {
  const files = { edl: { 7: { title: 'Annie', sourceRef: { workId: 7, tagSetId: 1 }, cues: [{ id: 'a' }] } }, override: {} };
  const repo = {
    getMatchIndex: vi.fn(async () => ({ map: {} })),
    listOverrides: vi.fn(async () => Object.keys(files.override)),
    listEdls: vi.fn(async () => Object.keys(files.edl)),
    getEdl: vi.fn(async (rk) => files.edl[rk] || null),
    saveEdl: vi.fn(async (rk, edl) => { files.edl[rk] = edl; }),
    getRefinedEdl: vi.fn(async () => null),
    getOverride: vi.fn(async (rk) => files.override[rk] || null),
    saveOverride: vi.fn(async (rk, o) => { files.override[rk] = o; }),
  };
  const plex = {
    getLibrarySections: vi.fn(async () => ({ MediaContainer: { Directory: [{ key: '1', type: 'movie' }] } })),
    getContainer: vi.fn(async () => ({ MediaContainer: { Metadata: plexItems } })),
  };
  const records = {};
  const jobs = { record: vi.fn(async (rk) => records[rk] || null) };
  const logger = { info: vi.fn(), warn: vi.fn() };
  const lib = new ContentFilterLibrary({ contentFilterRepository: repo, jobs, digestOf: async () => 'D', now: () => 0, plex, logger });
  return { lib, files, records, logger };
};

describe('ContentFilterLibrary: start a filter', () => {
  it('searches the Plex movie snapshot by title', async () => {
    const { lib } = setup();
    expect((await lib.plexMovies({ q: 'hei' })).movies).toEqual([
      { ratingKey: '5', title: 'Heidi', year: 1937, hasFilter: false, reading: false },
      { ratingKey: '6', title: 'The Heiress', year: 1949, hasFilter: false, reading: false },
    ]);
    expect((await lib.plexMovies({ q: 'ANNIE' })).movies).toEqual([{ ratingKey: '7', title: 'Annie', year: 1982, hasFilter: true, reading: false }]);
    expect((await lib.plexMovies({ q: 'h' })).movies).toEqual([]);
  });

  it('starts a film: an empty household cue list and an override', async () => {
    const { lib, files, logger } = setup();
    expect(await lib.startFilm({ ratingKey: '5', by: 'parent' })).toEqual({ ratingKey: '5', title: 'Heidi', year: 1937 });
    expect(files.edl[5]).toEqual({ contentId: 'plex:5', title: 'Heidi', year: 1937, source: 'household', sourceRef: { ratingKey: '5' }, runtimeUnalteredSec: 5280, precision: 'ms', cues: [] });
    expect(files.override[5]).toEqual({ contentId: 'plex:5' });
    expect(logger.info).toHaveBeenCalledWith('content-filter.film.started', expect.objectContaining({ ratingKey: '5', by: 'parent' }));
  });

  it('refuses a film that already has a cue list (409) or is not a Plex movie (404)', async () => {
    const { lib } = setup();
    await expect(lib.startFilm({ ratingKey: '7' })).rejects.toMatchObject({ status: 409 });
    await expect(lib.startFilm({ ratingKey: '99' })).rejects.toMatchObject({ status: 404 });
  });

  it('a started film is listed in progress (never "Not started"), as a household film', async () => {
    const { lib, files } = setup();
    await lib.list({ view: 'active' });
    await lib.startFilm({ ratingKey: '5' });
    const { films } = await lib.list({ view: 'active' });
    const f = films.find((x) => x.ratingKey === '5');
    expect(f).toMatchObject({ household: true, parts: 0, match: 'verified', stage: 'audited' });
    files.override[5] = { contentId: 'plex:5', addCues: [{ id: 'hand-a', source: 'household', in: 1, out: 2 }], review: { 'cue:hand-a': { span: [1, 2], verdict: 'approve' } } };
    lib.invalidate('5');
    const again = (await lib.list({ view: 'active' })).films.find((x) => x.ratingKey === '5');
    expect(again.parts).toBe(1);
  });
});

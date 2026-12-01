import { describe, it, expect, vi } from 'vitest';
import { ContentFilterLibrary } from './ContentFilterLibrary.mjs';

const index = { map: {
  'plex:1': { title: 'Back to the Future', plexType: 'movie', vidangel: { slug: 'bttf', tagCount: 200 } },
  'plex:2': { title: 'Annie', plexType: 'movie', vidangel: { slug: 'annie', tagCount: 30 } },
  'plex:3': { title: 'A Show', plexType: 'show', vidangel: { slug: 's', tagCount: 10 } },
  'plex:4': { title: 'No Tags', plexType: 'movie', vidangel: { slug: 'n', tagCount: 0 } },
} };
const setup = () => {
  const repo = {
    getMatchIndex: vi.fn(async () => index),
    listOverrides: vi.fn(async () => ['1', '9']),
    getEdl: vi.fn(async (rk) => (rk === '1' || rk === '9' ? { title: rk === '9' ? 'Zed' : 'Back to the Future', sourceRef: { workId: Number(rk), tagSetId: 1 } }
      : rk === '2' ? { title: 'Annie' } : null)),
    // As the repository: no refined EDL for an EDL with no source ids.
    getRefinedEdl: vi.fn(async (edl) => (edl?.sourceRef?.workId == null ? null : edl.sourceRef.workId === 1 ? { year: 1985, scenes: [], certification: { level: 'machine' } } : { certification: { level: 'none' } })),
    getOverride: vi.fn(async (rk) => (rk === '1' ? { review: { 'cue:a': { span: [1, 2] } } } : null)),
  };
  const records = { 1: { runs: [{ status: 'failed', step: 'refine', steps: [{ name: 'refine', error: 'boom' }] }], audit: { ok: true, digest: 'D', rows: [{ id: 'cue:a', in: 1, out: 2 }, { id: 'cue:b', in: 3, out: 4 }] } } };
  const jobs = { record: vi.fn(async (rk) => records[rk] || null) };
  const clock = { t: 0 };
  return { repo, jobs, clock, lib: new ContentFilterLibrary({ contentFilterRepository: repo, jobs, digestOf: async () => 'D', now: () => clock.t }) };
};

describe('ContentFilterLibrary', () => {
  it('lists index movies with tags plus override-only titles, by title, with stage, job and reviewed', async () => {
    const { lib } = setup();
    const { films } = await lib.list({});
    expect(films.map((f) => [f.ratingKey, f.stage])).toEqual([['2', 'rough'], ['1', 'machine'], ['9', 'refined']]);
    expect(films[1]).toMatchObject({ title: 'Back to the Future', year: 1985, job: { status: 'failed', step: 'refine', error: 'boom' }, reviewed: { n: 1, m: 2 } });
    // The rail's counts ride along, so a card says the film page's next step.
    expect(films[1].rail).toEqual({ toRefine: 0, toCheck: 0, redo: 0 });
    expect(films[0].rail).toBeNull();
  });
  it('filters by stage and by a case-insensitive title query', async () => {
    const { lib } = setup();
    expect((await lib.list({ q: 'FUTURE' })).films.map((f) => f.ratingKey)).toEqual(['1']);
    expect((await lib.list({ stage: 'rough' })).films.map((f) => f.ratingKey)).toEqual(['2']);
  });
  it('a second call reads no files until invalidated', async () => {
    const { lib, repo } = setup();
    await lib.list({});
    const calls = repo.getEdl.mock.calls.length + repo.getMatchIndex.mock.calls.length;
    await lib.list({});
    expect(repo.getEdl.mock.calls.length + repo.getMatchIndex.mock.calls.length).toBe(calls);
    lib.invalidate('1');
    await lib.list({});
    expect(repo.getEdl.mock.calls.length).toBe(calls - 1 + 1);
  });
  it('a film with an active run shows its current step without invalidation', async () => {
    const { lib, jobs } = setup();
    let step = 'preflight';
    jobs.record.mockImplementation(async (rk) => (rk === '2' ? { runs: [{ status: 'running', step, steps: [] }] } : null));
    expect((await lib.list({ q: 'annie' })).films[0].job).toMatchObject({ status: 'running', step: 'preflight' });
    step = 'refine';
    expect((await lib.list({ q: 'annie' })).films[0].job).toMatchObject({ status: 'running', step: 'refine' });
  });
  it('re-reads the title index after 10 minutes (new matches appear without a restart)', async () => {
    const { lib, repo, clock } = setup();
    await lib.list({});
    await lib.list({});
    expect(repo.getMatchIndex).toHaveBeenCalledTimes(1);
    clock.t += 10 * 60 * 1000 + 1;
    await lib.list({});
    expect(repo.getMatchIndex).toHaveBeenCalledTimes(2);
  });

  describe('Plex linkage', () => {
    const plexWith = (keys) => ({
      getLibrarySections: vi.fn(async () => ({ MediaContainer: { Directory: [{ key: '1', type: 'movie' }, { key: '2', type: 'show' }] } })),
      getContainer: vi.fn(async (k) => (k === '/library/sections/1/all'
        ? { MediaContainer: { Metadata: keys.map((rk) => ({ ratingKey: rk, title: `Live ${rk}`, year: 2001 })) } }
        : (() => { throw new Error('shows must not be read'); })())),
    });
    const withPlex = (plex) => {
      const { repo, jobs, clock } = setup();
      repo.getMatchIndexWrittenAt = async () => '2026-06-30T00:00:00.000Z';
      return { repo, jobs, clock, lib: new ContentFilterLibrary({ contentFilterRepository: repo, jobs, digestOf: async () => 'D', now: () => clock.t, plex }) };
    };
    it('marks linked and unlinked films, adds a thumb and fills a missing year/title from Plex', async () => {
      const { lib } = withPlex(plexWith(['1', '9']));
      const { films, meta } = await lib.list({});
      const by = Object.fromEntries(films.map((f) => [f.ratingKey, f]));
      expect(by['1']).toMatchObject({ linked: true, thumb: '/api/v1/proxy/plex/library/metadata/1/thumb?w=120&h=180' });
      expect(by['2']).toMatchObject({ linked: false, thumb: null });
      expect(by['9']).toMatchObject({ linked: true, title: 'Zed' });
      expect(by['2'].year).toBeNull();
      expect(meta).toEqual({ indexedAt: '2026-06-30T00:00:00.000Z', total: 3, unlinked: 1, verified: 2, unmatched: 1 });
    });
    it('Plex down gives linked: null for every film and never fails the list', async () => {
      const plex = { getLibrarySections: vi.fn(async () => { throw new Error('down'); }), getContainer: vi.fn() };
      const { lib } = withPlex(plex);
      const { films, meta } = await lib.list({});
      expect(films.every((f) => f.linked === null && f.thumb === null)).toBe(true);
      expect(meta.unlinked).toBe(0);
    });
    it('reads the live keys once per TTL', async () => {
      const plex = plexWith(['1']);
      const { lib, clock } = withPlex(plex);
      await lib.list({}); await lib.list({});
      expect(plex.getLibrarySections).toHaveBeenCalledTimes(1);
      clock.t += 10 * 60 * 1000 + 1;
      await lib.list({});
      expect(plex.getLibrarySections).toHaveBeenCalledTimes(2);
    });
    it('past the TTL the old snapshot answers at once while the next sweep runs', async () => {
      const plex = plexWith(['1']);
      const { lib, clock } = withPlex(plex);
      await lib.list({});
      let release;
      plex.getLibrarySections.mockImplementationOnce(() => new Promise((r) => { release = r; }));
      clock.t += 10 * 60 * 1000 + 1;
      const stale = await lib.list({});
      expect(stale.films.find((f) => f.ratingKey === '1').linked).toBe(true);
      expect(plex.getLibrarySections).toHaveBeenCalledTimes(2);
      release({ MediaContainer: { Directory: [] } });
      await new Promise((r) => setTimeout(r, 0));
      expect((await lib.list({})).films.find((f) => f.ratingKey === '1').linked).toBe(false);
    });
    it('a failed refresh keeps the last good snapshot and retries after 30 s', async () => {
      const plex = plexWith(['1']);
      const { lib, clock } = withPlex(plex);
      await lib.list({});
      plex.getLibrarySections.mockRejectedValueOnce(new Error('blip'));
      clock.t += 10 * 60 * 1000 + 1;
      await lib.list({});
      await new Promise((r) => setTimeout(r, 0));
      expect((await lib.list({})).films.find((f) => f.ratingKey === '1').linked).toBe(true);
      expect(plex.getLibrarySections).toHaveBeenCalledTimes(2);
      clock.t += 31 * 1000;
      await lib.list({});
      expect(plex.getLibrarySections).toHaveBeenCalledTimes(3);
    });
    it('a snapshot more than an hour old is not served: the read waits for the sweep', async () => {
      const plex = plexWith(['1']);
      const { lib, clock } = withPlex(plex);
      await lib.list({});
      plex.getContainer.mockImplementation(async () => ({ MediaContainer: { Metadata: [] } }));
      clock.t += 60 * 60 * 1000 + 1;
      expect((await lib.list({})).films.find((f) => f.ratingKey === '1').linked).toBe(false);
    });
    it('matchOf never answers from an expired snapshot (the run guard and the film page)', async () => {
      const plex = plexWith(['1']);
      const { lib, clock } = withPlex(plex);
      await lib.list({});
      plex.getContainer.mockImplementation(async () => ({ MediaContainer: { Metadata: [] } }));
      clock.t += 10 * 60 * 1000 + 1;
      expect((await lib.matchOf('1')).match).toBe('unmatched');
    });
    it("view 'active' keeps an unmatched film whose run is open (the page polls on it)", async () => {
      const { jobs, lib } = withPlex(plexWith(['1', '9']));
      jobs.record.mockImplementation(async (rk) => (rk === '2' ? { runs: [{ status: 'running', step: 'refine' }] } : null));
      const active = await lib.list({ view: 'active' });
      expect(active.films.find((f) => f.ratingKey === '2')).toMatchObject({ match: 'unmatched', job: { status: 'running' } });
      expect(active.meta.deferred.unmatched).toBe(0);
    });
    it('a film with a run in progress carries what its card shows: kind, start, steps and the measured count (2026-11-30)', async () => {
      const { jobs, lib } = withPlex(plexWith(['1', '9']));
      jobs.record.mockImplementation(async (rk) => (rk === '1' ? { runs: [{ status: 'running', step: 'refine', kind: 'make', steps: [
        { name: 'preflight', status: 'done', startedAt: '2026-11-30T18:49:30Z', log: ['x'] },
        { name: 'refine', status: 'running', startedAt: '2026-11-30T18:49:41Z', progress: { phase: 'measure', done: 5, total: 22, firstAt: '2026-11-30T19:40:00Z', recent: [{ cue: 'a' }] } },
      ] }] } : null));
      const film = (await lib.list({})).films.find((f) => f.ratingKey === '1');
      expect(film.job).toEqual({ status: 'running', step: 'refine', error: null, kind: 'make', startedAt: '2026-11-30T18:49:30Z', steps: [
        { name: 'preflight', status: 'done' },
        { name: 'refine', status: 'running', progress: { phase: 'measure', done: 5, total: 22, firstAt: '2026-11-30T19:40:00Z' } },
      ] });
    });
    it("view 'active' leaves out untouched rough films and films not matched to Plex, counting them", async () => {
      const plex = plexWith(['1', '9']);
      const { repo, lib } = withPlex(plex);
      repo.getEdl.mockImplementation(async (rk) => (rk === '1' || rk === '9' ? { title: rk === '9' ? 'Zed' : 'Back to the Future', year: 2001, sourceRef: { workId: Number(rk), tagSetId: 1 } }
        : rk === '2' ? { title: 'Annie' } : null));
      repo.getRefinedEdl.mockImplementation(async (edl) => (edl?.sourceRef?.workId === 1 ? { year: 1985, scenes: [], certification: { level: 'machine' } } : null));
      const all = await lib.list({});
      const active = await lib.list({ view: 'active' });
      expect(all.films.map((f) => f.ratingKey).sort()).toEqual(['1', '2', '9']);
      // 1 has a run (failed) so it is in hand; 9 is rough and untouched; 2 is not in Plex.
      expect(active.films.map((f) => f.ratingKey)).toEqual(['1']);
      expect(active.meta.deferred).toEqual({ rough: 1, unmatched: 1 });
      expect(active.meta.total).toBe(all.meta.total);
      expect(all.meta.deferred).toBeUndefined();
    });
    it('without a plex client linked is null', async () => {
      const { lib } = withPlex(null);
      expect((await lib.list({})).films.every((f) => f.linked === null)).toBe(true);
    });

    it('two simultaneous list() calls share one Plex sweep', async () => {
      const plex = plexWith(['1']);
      const { lib } = withPlex(plex);
      await Promise.all([lib.list({}), lib.list({})]);
      expect(plex.getLibrarySections).toHaveBeenCalledTimes(1);
    });
    it('a Plex failure is retried after 30 s, not 10 minutes', async () => {
      const plex = plexWith(['1']);
      plex.getLibrarySections.mockRejectedValueOnce(new Error('blip'));
      const { lib, clock } = withPlex(plex);
      expect((await lib.list({})).films[0].linked).toBeNull();
      clock.t += 31 * 1000;
      expect((await lib.list({})).films.find((f) => f.ratingKey === '1').linked).toBe(true);
    });
  });

  describe('Plex match (title + year)', () => {
    const live = (items) => ({
      getLibrarySections: vi.fn(async () => ({ MediaContainer: { Directory: [{ key: '1', type: 'movie' }] } })),
      getContainer: vi.fn(async () => ({ MediaContainer: { Metadata: items } })),
    });
    const build = ({ map, unmatched = {}, edls, items, overrides = [], parked = {}, edlKeys = null }) => {
      const repo = {
        ...(edlKeys ? { listEdls: vi.fn(async () => edlKeys) } : {}),
        getParkedEdl: vi.fn(async (rk) => parked[rk] || null),
        getMatchIndex: vi.fn(async () => ({ map, unmatched })),
        listOverrides: vi.fn(async () => overrides),
        getEdl: vi.fn(async (rk) => edls[rk] || null),
        getRefinedEdl: vi.fn(async () => null),
        getOverride: vi.fn(async () => null),
      };
      const jobs = { record: vi.fn(async () => null) };
      return new ContentFilterLibrary({ contentFilterRepository: repo, jobs, digestOf: async () => 'D', plex: items ? live(items) : null });
    };
    const m = (title, id) => ({ title, plexType: 'movie', vidangel: { id, slug: 's', tagCount: 9 } });
    const e = (title, year, workId, runtime = 6000) => ({ title, year, runtimeUnalteredSec: runtime, sourceRef: { workId, tagSetId: 1 } });

    it('verified when the live film is within a year; a year-off key is unmatched naming the Plex year, with no poster', async () => {
      const lib = build({
        map: { 'plex:1': m('Gladiator', 11), 'plex:2': m('Casino Royale', 12) },
        edls: { 1: e('Gladiator', 2000, 11), 2: e('Casino Royale', 2006, 12) },
        items: [{ ratingKey: '1', title: 'Gladiator', year: 2000, duration: 6000 * 1000 }, { ratingKey: '2', title: 'Casino Royale', year: 1954, duration: 6000 * 1000 }],
      });
      const { films, meta } = await lib.list({});
      const by = Object.fromEntries(films.map((f) => [f.ratingKey, f]));
      expect(by['1']).toMatchObject({ match: 'verified', unmatched: null, runtimeWarning: null });
      expect(by['2']).toMatchObject({ match: 'unmatched', unmatched: { reason: 'year-mismatch', text: 'Plex has the 1954 film' }, thumb: null, linked: true });
      expect(meta).toMatchObject({ total: 2, verified: 1, unmatched: 1 });
    });
    it('a runtime more than 5 minutes off stays verified with a warning', async () => {
      const lib = build({ map: { 'plex:1': m('Almost Famous', 11) }, edls: { 1: e('Almost Famous', 2000, 11, 124 * 60) },
        items: [{ ratingKey: '1', title: 'Almost Famous', year: 2000, duration: 162 * 60 * 1000 }] });
      expect((await lib.list({})).films[0]).toMatchObject({ match: 'verified', runtimeWarning: { edlMin: 124, plexMin: 162 } });
    });
    it('the index\'s unmatched entries are listed with their reason; a stale key is "no Plex film"', async () => {
      const lib = build({
        map: { 'plex:5': m('12 Strong', 15) },
        unmatched: { 'plex:7': { title: 'Shaft', plexType: 'movie', year: 2000, reason: 'ambiguous', plexKeys: ['8', '9'], vidangel: { id: 17, tagCount: 3 } } },
        edls: { 5: e('12 Strong', 2018, 15), 7: e('Shaft', 2000, 17) },
        items: [{ ratingKey: '7', title: 'Shaft', year: 2000 }],
      });
      const by = Object.fromEntries((await lib.list({})).films.map((f) => [f.ratingKey, f]));
      expect(by['5'].unmatched).toEqual({ reason: 'not-in-plex', text: 'no Plex film' });
      expect(by['7']).toMatchObject({ match: 'unmatched', unmatched: { text: 'several Plex films' }, title: 'Shaft' });
    });
    it('an override key whose film another entry holds is a duplicate', async () => {
      const lib = build({ map: { 'plex:1': m('Back to the Future', 11) }, overrides: ['2'],
        edls: { 1: e('Back to the Future', 1985, 11), 2: e('Back to the Future', 1985, 11) },
        items: [{ ratingKey: '1', title: 'Back to the Future', year: 1985 }] });
      const by = Object.fromEntries((await lib.list({})).films.map((f) => [f.ratingKey, f]));
      expect(by['1'].match).toBe('verified');
      expect(by['2'].unmatched).toEqual({ reason: 'duplicate', text: 'another entry has this film' });
    });
    it('lists only films with an EDL: a mapped Plex film with none yet is absent, and not counted', async () => {
      const lib = build({ map: { 'plex:1': m('Gladiator', 11), 'plex:3': m('Vivo', 13) }, overrides: ['4'],
        edls: { 1: e('Gladiator', 2000, 11) },
        items: [{ ratingKey: '1', title: 'Gladiator', year: 2000 }, { ratingKey: '3', title: 'Vivo', year: 2021 }, { ratingKey: '4', title: 'X', year: 2001 }] });
      const { films, meta } = await lib.list({});
      expect(films.map((f) => f.ratingKey)).toEqual(['1']);
      expect(meta).toMatchObject({ total: 1, verified: 1, unmatched: 0 });
      expect((await lib.list({ q: 'vivo' })).films).toEqual([]);
    });
    it('an unmatched film whose EDL was set aside stays listed from the parked EDL; a parked duplicate does not', async () => {
      const lib = build({ map: { 'plex:6': m('X', 13) }, unmatched: { 'plex:5': { title: 'Casino Royale', plexType: 'movie', year: 2006, reason: 'year-mismatch', plexYears: [1954], vidangel: { id: 12 } } },
        edls: {}, parked: { 5: e('Casino Royale', 2006, 12), 6: e('X', 2001, 13) },
        items: [{ ratingKey: '5', title: 'Casino Royale', year: 1954 }, { ratingKey: '6', title: 'X', year: 2001 }] });
      const { films } = await lib.list({});
      expect(films.map((f) => [f.ratingKey, f.match, f.unmatched?.text])).toEqual([['5', 'unmatched', 'Plex has the 1954 film']]);
    });
    it('matchOf answers for one film (the review page and the run guard)', async () => {
      const lib = build({ map: { 'plex:2': m('Casino Royale', 12) }, edls: { 2: e('Casino Royale', 2006, 12) },
        items: [{ ratingKey: '2', title: 'Casino Royale', year: 1954 }] });
      expect(await lib.matchOf('2')).toMatchObject({ match: 'unmatched', title: 'Casino Royale', year: 2006, unmatched: { text: 'Plex has the 1954 film' } });
      expect(await lib.matchOf('404')).toMatchObject({ match: 'unmatched', unmatched: { reason: 'not-in-plex' } });
    });
    it('an EDL from another source (no VidAngel work) is listed and searchable by its own title; a VidAngel EDL the index left out is not', async () => {
      const videoskip = { title: 'Home Alone', year: 1990, runtimeUnalteredSec: 6174, source: 'videoskip', sourceRef: { skipFileId: 362 } };
      const lib = build({ map: { 'plex:1': m('Back to the Future', 11) },
        edls: { 1: e('Back to the Future', 1985, 11), 2: e('Back to the Future', 1985, 11), 7: videoskip, 8: { title: 'Wrong', year: 1990, runtimeUnalteredSec: 6000, sourceRef: {} } },
        edlKeys: ['1', '2', '7', '8'],
        items: [{ ratingKey: '1', title: 'Back to the Future', year: 1985 }, { ratingKey: '7', title: 'Home Alone', year: 1990, duration: 6180 * 1000 }, { ratingKey: '8', title: 'Wrong', year: 1954 }] });
      const { films, meta } = await lib.list({});
      const by = Object.fromEntries(films.map((f) => [f.ratingKey, f]));
      expect(Object.keys(by).sort()).toEqual(['1', '7', '8']);
      expect(by['7']).toMatchObject({ title: 'Home Alone', year: 1990, stage: 'rough', match: 'verified', linked: true });
      expect(by['7'].thumb).toMatch(/metadata\/7\/thumb/);
      // Its key still has to be the film: another year's film is not matched.
      expect(by['8']).toMatchObject({ match: 'unmatched', unmatched: { reason: 'year-mismatch' } });
      expect(meta).toMatchObject({ total: 3, verified: 2 });
      expect((await lib.list({ q: 'home alone' })).films.map((f) => f.ratingKey)).toEqual(['7']);
      expect((await lib.matchOf('7')).match).toBe('verified');
    });
    it('a search lists both sections; each film carries its match', async () => {
      const lib = build({ map: { 'plex:1': m('Robin Hood', 11), 'plex:2': m('Robin Hood', 12) },
        edls: { 1: e('Robin Hood', 2010, 11), 2: e('Robin Hood', 1973, 12) }, items: [{ ratingKey: '1', title: 'Robin Hood', year: 2010 }, { ratingKey: '2', title: 'Robin Hood', year: 2010 }] });
      const r = await lib.list({ q: 'robin' });
      expect(r.films.map((f) => f.match)).toEqual(['verified', 'unmatched']);
    });
  });
});

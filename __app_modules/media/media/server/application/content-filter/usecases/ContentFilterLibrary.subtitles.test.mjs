import { describe, it, expect, vi } from 'vitest';
import { ContentFilterLibrary } from './ContentFilterLibrary.mjs';
import { JobConflict } from '../jobs/ContentFilterJobs.mjs';
import { SUBTITLE_PENDING_STATUSES } from '../../../domain/content-filter/subtitleCues.mjs';

// Start a filter from a film's subtitles (ops:docs/superpowers/specs/2026-12-01-content-filter-subtitle-to-cue-pipeline-design.md).
const plexItems = [
  { ratingKey: 5, title: 'Film A', year: 1990, duration: 5400000 },
  { ratingKey: 6, title: 'Film B', year: 1991, duration: 5400000 },
  { ratingKey: 7, title: 'Film C', year: 1992, duration: 5400000 },
];
const parts = {
  5: { Stream: [
    { id: 20, streamType: 2, languageCode: 'eng', selected: true },
    { id: 31, streamType: 3, codec: 'srt', languageCode: 'eng', hearingImpaired: true },
    { id: 32, streamType: 3, codec: 'srt', languageCode: 'eng' },
    { id: 33, streamType: 3, codec: 'pgs', languageCode: 'eng' },
  ] },
  6: { Stream: [{ id: 20, streamType: 2, languageCode: 'eng' }, { id: 41, streamType: 3, codec: 'pgs', languageCode: 'eng' }] },
};
const setup = ({ parked = {} } = {}) => {
  const files = { edl: { 7: { title: 'Film C', sourceRef: { workId: 7, tagSetId: 1 }, cues: [{ id: 'a' }] } }, override: {} };
  const repo = {
    getMatchIndex: vi.fn(async () => ({ map: {} })),
    listOverrides: vi.fn(async () => Object.keys(files.override)),
    listEdls: vi.fn(async () => Object.keys(files.edl)),
    getEdl: vi.fn(async (rk) => files.edl[rk] || null),
    getParkedEdl: vi.fn(async (rk) => parked[rk] || null),
    saveEdl: vi.fn(async (rk, edl) => { files.edl[rk] = edl; }),
    getRefinedEdl: vi.fn(async () => null),
    getOverride: vi.fn(async (rk) => files.override[rk] || null),
    saveOverride: vi.fn(async (rk, o) => { files.override[rk] = o; }),
  };
  const plex = {
    getLibrarySections: vi.fn(async () => ({ MediaContainer: { Directory: [{ key: '1', type: 'movie' }] } })),
    getContainer: vi.fn(async (p) => {
      const m = /^\/library\/metadata\/(\d+)$/.exec(p);
      if (m) return { MediaContainer: { Metadata: [{ ratingKey: m[1], Media: [{ Part: [parts[m[1]] || { Stream: [] }] }] }] } };
      return { MediaContainer: { Metadata: plexItems } };
    }),
  };
  const records = {};
  const jobs = {
    record: vi.fn(async (rk) => records[rk] || null),
    subtitleFilms: vi.fn(async () => Object.entries(records)
      .filter(([, r]) => { const run = r.runs.at(-1); return run?.kind === 'subtitles' && ['queued', 'running', 'failed', 'interrupted'].includes(run.status); })
      .map(([rk, r]) => ({ ratingKey: rk, run: r.runs.at(-1) }))),
    enqueue: vi.fn(async ({ ratingKey, kind, subtitle, by }) => {
      const rec = records[ratingKey] || (records[ratingKey] = { ratingKey, runs: [] });
      if (rec.runs.some((r) => r.status === 'queued' || r.status === 'running')) throw new JobConflict();
      const run = { id: `r${rec.runs.length + 1}`, kind, subtitle, status: 'queued', step: null, steps: [], requestedBy: by };
      rec.runs.push(run);
      return run;
    }),
  };
  const logger = { info: vi.fn(), warn: vi.fn() };
  const lib = new ContentFilterLibrary({ contentFilterRepository: repo, jobs, digestOf: async () => 'D', now: () => 0, plex, logger });
  return { lib, files, records, jobs, logger };
};

describe('ContentFilterLibrary: start from subtitles', () => {
  it('startFromSubtitles queues a run with the ordered stream ids and lists the film at once', async () => {
    const { lib, jobs, logger } = setup();
    await lib.list({ view: 'active' }); // the index is built before the start
    const out = await lib.startFromSubtitles({ ratingKey: '5', by: 'parent' });
    expect(out).toMatchObject({ ratingKey: '5', title: 'Film A', year: 1990, run: { kind: 'subtitles', status: 'queued' } });
    expect(jobs.enqueue).toHaveBeenCalledWith(expect.objectContaining({ ratingKey: '5', kind: 'subtitles', subtitle: { streamIds: [32, 31] }, by: 'parent' }));
    expect(logger.info).toHaveBeenCalledWith('content-filter.subtitles.queued', expect.objectContaining({ ratingKey: '5', streams: [32, 31], by: 'parent' }));
    const f = (await lib.list({ view: 'active' })).films.find((x) => x.ratingKey === '5');
    expect(f).toMatchObject({ pendingSubtitles: true, stage: 'running', match: 'verified', job: { status: 'queued', kind: 'subtitles' } });
    expect((await lib.plexMovies({ q: 'film' })).movies.find((m) => m.ratingKey === '5')).toMatchObject({ hasFilter: false, reading: true, readStatus: 'queued' });
  });

  it('a Plex row says how a read ended, so Start a filter never calls a failed read "reading"', async () => {
    const { lib, records } = setup();
    records[5] = { ratingKey: '5', runs: [{ id: 'r1', kind: 'subtitles', status: 'failed', step: 'subtitles', steps: [] }] };
    expect((await lib.plexMovies({ q: 'film a' })).movies[0]).toMatchObject({ ratingKey: '5', reading: true, readStatus: 'failed' });
  });

  it('a pending film is listed after a restart (from the run store)', async () => {
    const { lib, records } = setup();
    records[5] = { ratingKey: '5', runs: [{ id: 'r1', kind: 'subtitles', status: 'running', step: 'subtitles', steps: [] }] };
    const f = (await lib.list({ view: 'active' })).films.find((x) => x.ratingKey === '5');
    expect(f).toMatchObject({ pendingSubtitles: true, title: 'Film A' });
  });

  it('refuses a film with an EDL', async () => {
    const { lib, jobs, logger } = setup();
    await expect(lib.startFromSubtitles({ ratingKey: '7' })).rejects.toMatchObject({ status: 409, message: 'This film already has a filter.' });
    expect(jobs.enqueue).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith('content-filter.subtitles.refused', { ratingKey: '7', reason: 'has-edl' });
  });

  it('refuses a film whose EDL was parked, and one not in Plex', async () => {
    const { lib, jobs, logger } = setup({ parked: { 5: { cues: [] } } });
    await expect(lib.startFromSubtitles({ ratingKey: '5' })).rejects.toMatchObject({ status: 409, message: 'This film already has a filter.' });
    await expect(lib.startFromSubtitles({ ratingKey: '99' })).rejects.toMatchObject({ status: 404, message: 'That is not a film in Plex.' });
    expect(logger.info).toHaveBeenCalledWith('content-filter.subtitles.refused', { ratingKey: '99', reason: 'not-in-plex' });
    expect(jobs.enqueue).not.toHaveBeenCalled();
  });

  it('refuses picture-only with the copy', async () => {
    const { lib, jobs, logger } = setup();
    await expect(lib.startFromSubtitles({ ratingKey: '6' })).rejects.toMatchObject({ status: 409, message: 'This film has only picture subtitles; add its parts by hand.' });
    expect(jobs.enqueue).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith('content-filter.subtitles.refused', { ratingKey: '6', reason: 'picture-only' });
  });

  it('refuses a film with no subtitles, and one with a run open', async () => {
    const { lib, records, logger } = setup();
    await expect(lib.startFromSubtitles({ ratingKey: '8' })).rejects.toMatchObject({ status: 404 });
    plexItems.push({ ratingKey: 8, title: 'Film D', year: 1993, duration: 5400000 });
    try {
      const s = setup();
      await expect(s.lib.startFromSubtitles({ ratingKey: '8' })).rejects.toMatchObject({ status: 409, message: 'This film has no subtitles in Plex.' });
      expect(s.logger.info).toHaveBeenCalledWith('content-filter.subtitles.refused', { ratingKey: '8', reason: 'none' });
    } finally { plexItems.pop(); }
    records[5] = { ratingKey: '5', runs: [{ id: 'r1', kind: 'make', status: 'running', steps: [] }] };
    await expect(lib.startFromSubtitles({ ratingKey: '5' })).rejects.toMatchObject({ status: 409, message: 'This film already has a run queued or running.' });
    expect(logger.info).toHaveBeenCalledWith('content-filter.subtitles.refused', { ratingKey: '5', reason: 'open-run' });
  });

  it('startFilm refuses while its subtitles are read', async () => {
    const { lib, files } = setup();
    await lib.startFromSubtitles({ ratingKey: '5' });
    await expect(lib.startFilm({ ratingKey: '5' })).rejects.toMatchObject({ status: 409, message: 'Its subtitles are being read. Wait for that, or stop it.' });
    expect(files.edl[5]).toBeUndefined();
  });

  it('startFilm refuses while any other run is open on the film, and writes nothing', async () => {
    const { lib, files, records } = setup();
    records[5] = { ratingKey: '5', runs: [{ id: 'r1', kind: 'make', status: 'running', step: 'export', steps: [] }] };
    await expect(lib.startFilm({ ratingKey: '5' })).rejects.toMatchObject({ status: 409, message: 'A run is open on this film. Wait for it, or stop it.' });
    expect(files.edl[5]).toBeUndefined();
    expect(files.override[5]).toBeUndefined();
  });

  it('the pending statuses are one shared list', () => {
    expect([...SUBTITLE_PENDING_STATUSES]).toEqual(['queued', 'running', 'failed', 'interrupted']);
  });

  it('a cancelled subtitles run lists nothing', async () => {
    const { lib, records } = setup();
    await lib.list({ view: 'active' });
    await lib.startFromSubtitles({ ratingKey: '5' });
    records[5].runs.at(-1).status = 'cancelled';
    lib.invalidate('5');
    expect((await lib.list()).films.find((x) => x.ratingKey === '5')).toBeUndefined();
    expect((await lib.plexMovies({ q: 'film a' })).movies[0]).toMatchObject({ ratingKey: '5', reading: false });
  });

  it('a failed one stays listed with its error', async () => {
    const { lib, records } = setup();
    records[5] = { ratingKey: '5', runs: [{ id: 'r1', kind: 'subtitles', status: 'failed', step: 'subtitles',
      steps: [{ name: 'subtitles', status: 'failed', error: 'This film has no subtitles in Plex.' }] }] };
    const f = (await lib.list({ view: 'active' })).films.find((x) => x.ratingKey === '5');
    expect(f).toMatchObject({ pendingSubtitles: true, stage: 'rough', job: { status: 'failed', error: 'This film has no subtitles in Plex.' } });
  });
});

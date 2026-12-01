import { describe, it, expect, vi } from 'vitest';
import { applyRunResults, recordRunUsage } from './content-filter-jobs.mjs';
import { GAINED_EDL_TEXT, subtitleEdl } from '../domain/content-filter/subtitleCues.mjs';
import { isHouseholdFilm, householdCertification } from '../domain/content-filter/householdFilm.mjs';

// A worker's results land through applyRunResults; a subtitles run's EDL is the film's first one.
const setup = ({ edl = null, override = null } = {}) => {
  const files = { edl, override };
  const repo = {
    getEdl: vi.fn(async () => files.edl),
    saveEdl: vi.fn(async (_rk, e) => { files.edl = e; }),
    getOverride: vi.fn(async () => files.override),
    saveOverride: vi.fn(async (_rk, o) => { files.override = o; }),
    saveRefinedEdl: vi.fn(async () => {}),
    saveRefineReview: vi.fn(async () => {}),
    saveTranscriptFile: vi.fn(async () => {}),
  };
  const logger = { info: vi.fn(), warn: vi.fn() };
  const recordUsage = vi.fn(async () => {});
  return { files, repo, logger, recordUsage, apply: applyRunResults({ repo, logger, recordUsage }) };
};

const wordCue = { id: 'srt1000_0', source: 'subtitles', type: 'mute', in: 1, out: 1.2, subtitles: { pass: 'words', judged: 'agree' } };
const sitCue = { id: 'sit2000-violence', source: 'subtitles', type: 'skip', in: 2, out: 4, subtitles: { pass: 'situations' } };
const jevRow = { ts: '2026-12-01T00:00:00.000Z', provider: 'jev', endpoint: '/decide', model: 'm', costUsd: 0.001, status: 'ok', app: 'other', feature: 'x', origin: 'cli:contentfilter', junk: 'drop me' };

describe('applyRunResults: a subtitles run', () => {
  it('refuses a subtitles result when the film has an EDL and writes nothing', async () => {
    const { apply, repo, logger, recordUsage } = setup({ edl: { source: 'vidangel', cues: [{ id: 'a' }] } });
    const edl = subtitleEdl({ ratingKey: '5', cues: [wordCue] });
    await expect(apply('5', { edl, override: { contentId: 'plex:5' }, aiUsage: [jevRow], subtitles: true })).rejects.toThrow(GAINED_EDL_TEXT);
    expect(repo.saveEdl).not.toHaveBeenCalled();
    expect(repo.saveOverride).not.toHaveBeenCalled();
    // The spend was billed whatever happens to the list.
    expect(recordUsage).toHaveBeenCalledTimes(1);
    expect(recordUsage.mock.calls[0][0]).toMatchObject({ provider: 'jev', app: 'media', feature: 'content-filter-subtitles' });
    expect(logger.warn).toHaveBeenCalledWith('content-filter.subtitles.save-refused', expect.objectContaining({ ratingKey: '5', reason: 'has-edl' }));
  });

  it('saves the subtitles EDL and an override, and records each Jev row with forced attribution', async () => {
    const { apply, repo, files, logger, recordUsage } = setup();
    const edl = subtitleEdl({ ratingKey: '5', cues: [wordCue, sitCue], unread: [{ in: 10, out: 20 }] });
    await apply('5', { edl, override: { contentId: 'plex:5' }, aiUsage: [jevRow, { provider: 'openai', endpoint: '/x' }], subtitles: true });
    expect(repo.saveEdl).toHaveBeenCalledWith('5', edl);
    expect(repo.saveEdl.mock.invocationCallOrder[0]).toBeLessThan(repo.saveOverride.mock.invocationCallOrder[0]);
    expect(files.override).toEqual({ contentId: 'plex:5' });
    expect(recordUsage).toHaveBeenCalledTimes(1);
    const row = recordUsage.mock.calls[0][0];
    expect(row).toMatchObject({ provider: 'jev', app: 'media', feature: 'content-filter-subtitles', origin: 'worker:content-filter', model: 'm', costUsd: 0.001 });
    expect(row).not.toHaveProperty('junk');
    expect(logger.info).toHaveBeenCalledWith('content-filter.subtitles.saved', expect.objectContaining({ ratingKey: '5', words: 1, situations: 1, unread: 1 }));
  });

  it('saves { contentId } as the override when the worker sent none and none is current', async () => {
    const { apply, files } = setup();
    await apply('5', { edl: subtitleEdl({ ratingKey: '5', cues: [wordCue] }), subtitles: true });
    expect(files.override).toEqual({ contentId: 'plex:5' });
  });

  it('a household EDL from an empty pass is saved like a film started from scratch', async () => {
    const { apply, files } = setup();
    await apply('5', { edl: subtitleEdl({ ratingKey: '5', title: 'Film A', cues: [] }), override: { contentId: 'plex:5' }, aiUsage: [], subtitles: true });
    expect(isHouseholdFilm(files.edl)).toBe(true);
    expect(files.edl.cues).toEqual([]);
    expect(householdCertification(files.override).level).toBe('none');
  });

  it('a subtitles result with no EDL throws and writes nothing', async () => {
    const { apply, repo, recordUsage } = setup();
    await expect(apply('5', { override: { contentId: 'plex:5' }, aiUsage: [jevRow], subtitles: true })).rejects.toThrow(/no cue list/i);
    expect(repo.saveEdl).not.toHaveBeenCalled();
    expect(repo.saveOverride).not.toHaveBeenCalled();
    expect(recordUsage).toHaveBeenCalledTimes(1);
  });

  it('keeps a worker row\'s ts only when it is a date', async () => {
    const { apply, recordUsage } = setup();
    await apply('5', { edl: subtitleEdl({ ratingKey: '5', cues: [wordCue] }), subtitles: true,
      aiUsage: [{ ...jevRow, ts: 'yesterday-ish' }, jevRow] });
    expect(recordUsage.mock.calls[0][0]).not.toHaveProperty('ts');
    expect(recordUsage.mock.calls[1][0].ts).toBe('2026-12-01T00:00:00.000Z');
  });

  it('recordRunUsage records only Jev rows, under forced attribution', async () => {
    const recordUsage = vi.fn(async () => {});
    await recordRunUsage({ recordUsage, logger: { warn: vi.fn() } })('5', [jevRow, { provider: 'openai' }, null]);
    expect(recordUsage).toHaveBeenCalledTimes(1);
    expect(recordUsage.mock.calls[0][0]).toMatchObject({ app: 'media', feature: 'content-filter-subtitles', origin: 'worker:content-filter' });
  });

  it('a ledger failure does not fail the save', async () => {
    const { apply, files, recordUsage } = setup();
    recordUsage.mockRejectedValueOnce(new Error('disk'));
    await apply('5', { edl: subtitleEdl({ ratingKey: '5', cues: [wordCue] }), aiUsage: [jevRow], subtitles: true });
    expect(files.edl.source).toBe('subtitles');
  });
});

describe('applyRunResults: other runs', () => {
  it('a refine result saves over an existing EDL as before', async () => {
    const { apply, repo } = setup({ edl: { source: 'vidangel', cues: [] }, override: { contentId: 'plex:5', review: { a: 1 } } });
    await apply('5', { refined: { cues: [] }, override: { contentId: 'plex:5', sync: { scale: 1 } } });
    expect(repo.saveRefinedEdl).toHaveBeenCalled();
    expect(repo.saveOverride).toHaveBeenCalledWith('5', { contentId: 'plex:5', sync: { scale: 1 }, review: { a: 1 } });
  });
});

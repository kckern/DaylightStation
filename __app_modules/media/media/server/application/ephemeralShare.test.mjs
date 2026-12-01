/**
 * A shared video (`share:<job>`) is ephemeral everywhere: it never appears in
 * the household recent, carry-on, continue, favourites, suggestions or ledger
 * lists, and never records progress, a ledger row or a watched mark. One table
 * of every list-producing or recording path.
 *
 * Reference: __docs/reference/core/share.md
 */
import { describe, it, expect, vi } from 'vitest';
import { HouseholdMediaMemoryService } from './HouseholdMediaMemoryService.mjs';
import { MediaSuggestionsService } from './MediaSuggestionsService.mjs';
import { PlayLedgerRecorder } from './PlayLedgerRecorder.mjs';
import { selectPlays } from '../domain/playLedger.mjs';
import { continueCandidates } from '../domain/continueListening.mjs';
import { addFavourite } from '../domain/householdMediaList.mjs';
import { RecordPlaybackProgress } from '../../../../../__capabilities/playback/server/application/usecases/RecordPlaybackProgress.mjs';
import { MarkContentWatched } from '../../../../../__capabilities/playback/server/application/usecases/MarkContentWatched.mjs';
import { MediaProgress } from '../../../../../__capabilities/content-catalog/server/domain/entities/MediaProgress.mjs';
import { RecordPlaybackOutcome } from '../../../../../__capabilities/playback/server/application/usecases/RecordPlaybackOutcome.mjs';
import { isEphemeralContentId } from '../../../../../__capabilities/playback/server/ephemeral-content.mjs';

const quiet = () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn() });
const SHARE = 'share:s0123456789ab';
const MOVIE = 'plex:film';
const spot = { 'fleet:livingroom-tv': { playhead: 4800, duration: 7200, lastPlayed: '2026-10-01 21:00:00' } };
const record = (contentId) => ({
  namespaceId: contentId.split(':')[0],
  progress: { contentId, playhead: 4800, duration: 7200, lastPlayed: '2026-10-01 21:00:00', lastDevice: 'fleet:livingroom-tv', spots: spot },
});
const ledgerRow = (contentId) => ({
  deviceId: 'fleet:livingroom-tv', contentId, title: contentId, kind: 'movie',
  localTime: '2026-10-02 07:10:00', startedAt: '2026-10-02T14:10:00.000Z',
});

function memoryService(records) {
  const favs = [];
  return new HouseholdMediaMemoryService({
    progressMemory: { listAllProgress: vi.fn(async () => records) },
    listsStore: {
      loadFavourites: vi.fn(async () => favs), saveFavourites: vi.fn(async (l) => { favs.splice(0, favs.length, ...l); }),
      loadRemoved: vi.fn(async () => ({})), saveRemoved: vi.fn(async () => {}),
    },
    contentCatalog: {
      resolveSource: vi.fn((source, id) => ({ source, localId: String(id).replace(/^\w+:/, '') })),
      getItem: vi.fn(async (_r, id) => ({ id, title: id, type: 'movie', metadata: { type: 'movie' } })),
      getList: vi.fn(async () => []),
    },
    markContentWatched: { execute: vi.fn() },
    nowPlaying: { list: vi.fn(async () => []) },
    nowTimestamp: () => '2026-10-02 23:00:00',
    clock: { now: () => Date.parse('2026-10-02T23:00:00Z') },
    logger: quiet(),
  });
}

describe('the ephemeral predicate', () => {
  it.each([
    [SHARE, true], ['share:x', true], ['SHARE:x', true], [' share:s1 ', true],
    ['plex:1', false], ['sharepoint:1', false], ['share', false], ['', false], [null, false], [undefined, false], [5, false],
  ])('%j -> %s', (id, expected) => expect(isEphemeralContentId(id)).toBe(expected));
});

describe('a share: id is in no household list', () => {
  const records = [record(SHARE), record(MOVIE)];

  it('recent', async () => {
    const { items } = await memoryService(records).recent({ limit: 20 });
    expect(items.map((i) => i.contentId)).toEqual([MOVIE]);
  });

  it('recent, from the play ledger alone', async () => {
    const service = new HouseholdMediaMemoryService({
      progressMemory: { listAllProgress: async () => [] },
      listsStore: { loadFavourites: async () => [], loadRemoved: async () => ({}), saveRemoved: async () => {}, saveFavourites: async () => {} },
      contentCatalog: { resolveSource: () => null, getItem: async () => null, getList: async () => [] },
      markContentWatched: { execute: vi.fn() },
      nowTimestamp: () => '2026-10-02 23:00:00',
      playLedger: { plays: async () => [ledgerRow(SHARE), ledgerRow(MOVIE)] },
      clock: { now: () => 0 },
      logger: quiet(),
    });
    const { items } = await service.recent({ limit: 20 });
    expect(items.map((i) => i.contentId)).toEqual([MOVIE]);
  });

  it('carry on (unfinished, open spot)', async () => {
    const { items, nowOn } = await memoryService(records).carryOn({ limit: 20 });
    expect([...items, ...nowOn].map((i) => i.contentId)).toEqual([MOVIE]);
  });

  it('continue listening', async () => {
    const result = await memoryService(records).continueListening({ limit: 20 });
    expect(JSON.stringify(result)).not.toContain('share:');
  });

  it('continue candidates (the pure rule behind Continue)', () => {
    const flat = (id) => ({ contentId: id, playhead: 600, duration: 7200, lastPlayed: '2026-10-01 21:00:00' });
    const out = continueCandidates([flat(SHARE), flat('abs:book')], { nowEpoch: Date.parse('2026-10-02T12:00:00Z') });
    expect(out.map((r) => r.contentId)).toEqual(['abs:book']);
  });

  it('favourites cannot be added, and a stored one is not suggested', async () => {
    expect(() => addFavourite([], { id: SHARE }, 't')).toThrow(/shared video/);
    expect(() => addFavourite([], { id: MOVIE }, 't')).not.toThrow();
    await expect(memoryService(records).addFavourite(null, { id: SHARE })).rejects.toThrow(/shared video/);
  });

  it('suggestions: time-of-day, favourites and carry-on rows', async () => {
    const rows = [1, 2, 3].map(() => ledgerRow(SHARE)).concat([1, 2, 3].map(() => ledgerRow(MOVIE)));
    const memory = {
      listFavourites: vi.fn(async () => ({ items: [{ id: SHARE, kind: 'item' }, { id: MOVIE, kind: 'item' }] })),
      carryOnBuild: vi.fn(async () => ({ candidates: [], nowOn: [] })),
      rankCarryOnBuild: vi.fn(async () => ({ items: [], nowOn: [] })),
      listRemoved: vi.fn(async () => ({ items: [] })),
      nowPlaying: vi.fn(async () => ({ known: true, list: [] })),
      describeMany: vi.fn(async (ids) => new Map(ids.map((id) => [id, { title: id, type: 'movie' }]))),
    };
    const service = new MediaSuggestionsService({
      memory, playLedger: { plays: async (q) => selectPlays(rows, q) }, recentAdditions: { list: async () => [] },
      screens: { aliasesOf: async (id) => [id] }, nowLocal: () => '2026-10-03 07:30:00',
      clock: { now: () => Date.parse('2026-10-03T14:30:00.000Z') }, logger: quiet(),
    });
    const result = await service.suggest({ deviceId: 'fleet:livingroom-tv' });
    expect(JSON.stringify(result)).not.toContain('share:');
    expect(JSON.stringify(result)).toContain(MOVIE);
  });
});

describe('a share: id records nothing', () => {
  it('the play ledger writes no row, and a stored one is not read back', async () => {
    const rows = [ledgerRow(SHARE)];
    const store = { append: vi.fn(async (r) => { rows.push(r); }), list: vi.fn(async () => rows) };
    const recorder = new PlayLedgerRecorder({ store, logger: quiet() });
    const at = { atEpoch: 1, startedAt: '2026-10-02T14:10:00.000Z', localTime: '2026-10-02 07:10:00' };
    expect(await recorder.observe({ deviceId: 'fleet:tv', contentId: SHARE, ...at })).toEqual({ opened: false, written: false });
    expect(await recorder.observe({ deviceId: 'fleet:tv', contentId: 'plex:9', metadata: { ephemeral: true }, ...at })).toEqual({ opened: false, written: false });
    expect(store.append).not.toHaveBeenCalled();
    expect(await recorder.plays({ nowEpoch: Date.parse('2026-10-03T00:00:00Z') })).toEqual([]);
  });

  describe('progress (RecordPlaybackProgress)', () => {
    // The job is gone (failed, or the app restarted): the id alone says it is ephemeral.
    it.each([
      ['an item that says so', async () => ({ title: 'Clip', type: 'video', metadata: { ephemeral: true } })],
      ['an id that resolves to no item', async () => null],
    ])('writes no playhead, session report, publication or user progress for %s', async (_n, getItem) => {
      const memory = { findProgress: vi.fn(async () => null), saveProgress: vi.fn(async () => {}) };
      const ledger = { observe: vi.fn(async () => {}), end: vi.fn(async () => {}) };
      const report = { execute: vi.fn(async () => {}) };
      const publications = { progressRecorded: vi.fn() };
      const userStore = { record: vi.fn(() => null) };
      const useCase = new RecordPlaybackProgress({
        contentCatalog: { resolveSource: () => ({ source: 'share' }), progressNamespace: async () => 'share', getItem },
        mediaProgressMemory: memory, playLedger: ledger, reportPlaybackSession: report,
        playbackPublications: publications, userVideoProgressStore: userStore,
        createMediaProgress: (p) => new MediaProgress(p),
        nowTimestamp: () => '2026-10-02 23:00:00', nowEpoch: () => 0, nowIso: () => '2026-10-02T23:00:00.000Z',
        logger: quiet(),
      });
      for (const extra of [{}, { naturalEnd: true, status: 'completed' }]) {
        await useCase.execute({ type: 'share', assetId: SHARE, seconds: 85, percent: 95, spotDeviceId: 'fleet:office-tv', deviceId: 'office-tv', userId: 'u', ...extra });
      }
      expect(memory.saveProgress).not.toHaveBeenCalled();
      expect(report.execute).not.toHaveBeenCalled();
      expect(publications.progressRecorded).not.toHaveBeenCalled();
      expect(userStore.record).not.toHaveBeenCalled();
    });
  });

  it('a screen that played X then a share is not "playing X" any more, and the share leaves no row', async () => {
    const rows = [];
    const recorder = new PlayLedgerRecorder({
      store: { append: vi.fn(async (r) => { rows.push(r); }), list: vi.fn(async () => rows) }, logger: quiet(),
    });
    const memory = { findProgress: vi.fn(async () => null), saveProgress: vi.fn(async () => {}) };
    let now = 1_000_000;
    const useCase = new RecordPlaybackProgress({
      contentCatalog: { resolveSource: () => ({ source: 'x' }), progressNamespace: async () => 'x', getItem: async () => null },
      mediaProgressMemory: memory, playLedger: recorder,
      createMediaProgress: (p) => new MediaProgress(p),
      nowTimestamp: () => '2026-10-02 23:00:00', nowEpoch: () => now, nowIso: () => '2026-10-02T23:00:00.000Z', logger: quiet(),
    });
    const beat = (assetId, extra = {}) => useCase.execute({ type: assetId.split(':')[0], assetId, seconds: 30, percent: 5, spotDeviceId: 'fleet:tv', deviceId: 'tv', ...extra });
    const nowPlaying = () => recorder.nowPlaying({ nowEpoch: now }).map((s) => s.contentId);

    await beat('plex:x');
    expect(nowPlaying()).toEqual(['plex:x']);
    now += 5_000;
    await beat(SHARE);
    expect(nowPlaying()).toEqual([]);          // not still "playing X" while the share plays
    now += 5_000;
    await beat(SHARE, { naturalEnd: true, status: 'completed' });
    expect(nowPlaying()).toEqual([]);
    expect(rows.map((r) => r.contentId)).toEqual(['plex:x']);   // the share wrote no row
    expect(memory.saveProgress).toHaveBeenCalledTimes(1);       // only X
  });

  it('the durable playback risk memory records nothing for a share', async () => {
    const riskRepository = { applyOutcome: vi.fn(async () => ({ duplicate: false, change: 'stepped', entry: {} })) };
    const useCase = new RecordPlaybackOutcome({ riskRepository, environmentVersion: 'v1', policy: { enabled: true }, logger: quiet() });
    const body = { incidentId: 'i1', kind: 'stepped', rung: { maxResolution: 720, maxVideoBitrate: 2000 }, display: 'tv', client: 'c' };
    expect(await useCase.execute({ ...body, contentId: SHARE })).toMatchObject({ change: 'ephemeral', entry: null });
    expect(riskRepository.applyOutcome).not.toHaveBeenCalled();
    await useCase.execute({ ...body, contentId: 'plex:film' });
    expect(riskRepository.applyOutcome).toHaveBeenCalledTimes(1);
  });

  it('a watched mark is refused', async () => {
    const memory = { listAllProgress: vi.fn(), saveProgress: vi.fn(), findProgress: vi.fn() };
    const mark = new MarkContentWatched({
      contentCatalog: { resolveSource: () => ({ source: 'share' }) }, mediaProgressMemory: memory,
      nowTimestamp: () => 't', logger: quiet(),
    });
    await expect(mark.execute({ contentId: SHARE, watched: true })).rejects.toThrow(/shared video/);
    expect(memory.saveProgress).not.toHaveBeenCalled();
  });
});

// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { PlaybackReadService } from "./PlaybackReadService.mjs";
import { ItemSelectionService } from "../../../../content-catalog/server/domain/services/ItemSelectionService.mjs";
import { PlayableItem } from "../../../../content-catalog/server/items.mjs";
import { MediaProgress } from "../../../../content-catalog/server/domain/entities/MediaProgress.mjs";
import { createPlaybackReadOperations } from "../../composition/content-api.mjs";
import { PlayResponseService } from "./PlayResponseService.mjs";

/**
 * PLAYING A CONTAINER NEVER REFUSES IT.
 *
 * 2026-09-14: `GET /api/v1/play/plex:696233` — a Plex season whose three episodes
 * were all finished — answered 404 "No playable items in container". The season
 * and its episodes were fine; the selection strategy drops watched items, and with
 * nothing left the play path had no fallback. The real ItemSelectionService runs
 * here, so the test fails if either the strategy or the fallback stops doing its job.
 */
const episode = (n, percent) => ({
  id: `plex:69623${3 + n}`,
  title: `Episode ${n}`,
  mediaUrl: `/api/v1/proxy/plex/stream/69623${3 + n}`,
  duration: 1800,
  percent,
});

function serviceOver(episodes) {
  const contentQueryService = {
    // Mirrors ContentQueryService.resolve: the real one supplies `random` to
    // every selection, which a random pick requires.
    resolve: async (_source, _localId, context, overrides) => ({
      items: ItemSelectionService.select(
        episodes,
        { ...context, containerType: 'watchlist' },
        { ...overrides, random: Math.random },
      ),
    }),
  };
  const contentCatalog = {
    getItem: async () => ({ id: 'plex:696233', title: 'Études', itemType: 'container' }),
    progressNamespace: async () => 'plex',
    describeItem: () => ({}),
  };
  const playResponseService = {
    getWatchState: async () => null,
    toPlayResponse: (item) => ({ id: item.id }),
  };
  return new PlaybackReadService({
    contentIdResolver: { resolve: () => ({ source: 'plex', localId: '696233' }) },
    contentCatalog,
    contentQueryService,
    playResponseService,
    now: () => new Date('2026-09-14T12:00:00Z'),
  });
}

describe('PlaybackReadService — playing a container', () => {
  it('plays a season whose every episode is finished instead of answering empty', async () => {
    const result = await serviceOver([episode(1, 100), episode(2, 100), episode(3, 100)])
      .resolve({ compoundId: 'plex:696233' });
    expect(result.kind).toBe('found');
    expect(result.body.id).toBe('plex:696234');
  });

  it('still skips finished episodes while an unfinished one remains', async () => {
    const result = await serviceOver([episode(1, 100), episode(2, 40), episode(3, 0)])
      .resolve({ compoundId: 'plex:696233' });
    expect(result.kind).toBe('found');
    expect(result.body.id).toBe('plex:696235');
  });

  it('shuffle over a finished season also plays rather than refusing', async () => {
    const result = await serviceOver([episode(1, 100), episode(2, 100)])
      .resolve({ compoundId: 'plex:696233', shuffle: true });
    expect(result.kind).toBe('found');
  });
});

describe('PlaybackReadService.peekStartPosition', () => {
  const svc = ({ item, startSec = 0 }) => {
    const playResponseService = {
      peekWatchState: async () => ({ playhead: startSec, duration: 6000, lastPlayed: '2026-11-20T09:00:00Z' }),
      startPositionFor: (_item, ws) => ws.playhead,
      getWatchState: () => { throw new Error('the peek must not use the writing read'); },
    };
    return new PlaybackReadService({
      contentIdResolver: { resolve: (id) => (id === 'nope:1' ? null : { source: 'plex', localId: '1' }) },
      contentCatalog: { getItem: async () => item, progressNamespace: async () => 'plex' },
      playResponseService,
    });
  };
  it('answers the start second of a direct play', async () => {
    expect(await svc({ item: { id: 'plex:1' }, startSec: 1234 }).peekStartPosition({ compoundId: 'plex:1' })).toEqual({ startSec: 1234, lastPlayedAt: '2026-11-20T09:00:00Z' });
  });
  it('cannot know ahead for a container, a missing item or an unknown id', async () => {
    expect(await svc({ item: { id: 'plex:1', itemType: 'container' } }).peekStartPosition({ compoundId: 'plex:1' })).toEqual({ startSec: null, lastPlayedAt: null });
    expect(await svc({ item: null }).peekStartPosition({ compoundId: 'plex:1' })).toEqual({ startSec: null, lastPlayedAt: null });
    expect(await svc({ item: {} }).peekStartPosition({ compoundId: 'nope:1' })).toEqual({ startSec: null, lastPlayedAt: null });
  });
});

/**
 * A BOOK IGNORES SHUFFLE ON THE PLAY ROUTE (2026-11-26): home's Play with shuffle
 * on picked a random part of a book. The queue already plays an ordered work in
 * order; the play route now does the same.
 */
describe('PlaybackReadService — shuffle on a book', () => {
  const parts = [1, 2, 3, 4, 5].map((n) => ({
    id: `plex:80${n}`, title: `Part ${n}`, mediaUrl: `/s/${n}`, duration: 3000,
    percent: n === 1 ? 100 : n === 2 ? 40 : 0,
    metadata: { librarySectionID: 9, librarySectionTitle: 'Audiobooks' },
  }));
  function serviceFor({ ordered }) {
    const picks = [];
    const contentQueryService = {
      resolve: async (_s, _l, _c, overrides) => {
        picks.push(overrides?.pick ?? 'next');
        // random pick → the last part; the plain pick → the part in progress
        return { items: overrides?.pick === 'random' ? [parts[4]] : [parts[1]] };
      },
    };
    const service = new PlaybackReadService({
      contentIdResolver: { resolve: () => ({ source: 'plex', localId: '800' }) },
      contentCatalog: {
        getItem: async () => ({ id: 'plex:800', title: 'A book', itemType: 'container' }),
        resolvePlayables: async () => parts,
        progressNamespace: async () => 'plex',
        describeItem: () => ({}),
      },
      contentQueryService,
      playResponseService: { getWatchState: async () => null, toPlayResponse: (item) => ({ id: item.id }) },
      isOrderedWork: () => ordered,
      logger: { info() {}, warn() {} },
    });
    return { service, picks };
  }

  it('plays the part in progress, not a random one, when the container is a book', async () => {
    const { service, picks } = serviceFor({ ordered: true });
    const result = await service.resolve({ compoundId: 'plex:800', shuffle: true });
    expect(result.body.id).toBe('plex:802');
    expect(picks).not.toContain('random');
  });

  it('still shuffles music', async () => {
    const { service, picks } = serviceFor({ ordered: false });
    const result = await service.resolve({ compoundId: 'plex:800', shuffle: true });
    expect(result.body.id).toBe('plex:805');
    expect(picks).toContain('random');
  });
});

/**
 * PLAY ON A BOOK STARTS WHERE ITS QUEUE WOULD (2026-12-01). The phone starts a
 * shared Libby audiobook through /play. /play picked the watchlist way (the part
 * in progress with the highest percent) and replayed a finished book's part 1 at
 * its old place near the end; /queue starts at the part heard last, and plays a
 * finished book again from the top. /play now asks the queue's own rule.
 * Built through the composition, so the wiring is under test too.
 */
describe('PlaybackReadService — play on an ordered work', () => {
  const book = [1, 2, 3].map((n) => new PlayableItem({
    id: `libby:loan-${n}`, localId: `loan-${n}`, source: 'libby', title: `Part ${n}`,
    mediaType: 'audio', mediaUrl: `/api/v1/proxy/libby/${n}`, duration: 1800, resumable: true,
    metadata: { libraryKind: 'books' },
  }));
  const row = (n, playhead, lastPlayed) => new MediaProgress({
    contentId: `libby:loan-${n}`, playhead, duration: 1800, playCount: playhead >= 1790 ? 1 : 0, lastPlayed,
  });

  function build({ items = book, rows = [], watchlistPick = items[0], resolvePlayables = null } = {}) {
    const calls = { resolvePlayables: 0, query: 0 };
    const byId = new Map(rows.map((r) => [r.contentId, r]));
    const mediaProgressMemory = {
      listSourceProgress: async () => rows,
      listProgress: async () => [],
      findProgress: async (id) => byId.get(id) ?? null,
    };
    const contentCatalog = {
      getItem: async () => ({ id: 'libby:loan', title: 'A book', itemType: 'container' }),
      resolvePlayables: async () => {
        calls.resolvePlayables += 1;
        return resolvePlayables ? resolvePlayables() : [...items];
      },
      progressNamespace: async () => 'libby',
      describeItem: () => ({}),
    };
    const contentQueryService = {
      resolve: async (_s, _l, _c, _o, { playables } = {}) => {
        calls.query += 1;
        if (!playables) await contentCatalog.resolvePlayables();
        return { items: [watchlistPick] };
      },
    };
    // The real one: its audio resume floor (30 s) and its resume: false are under test.
    const playResponseService = new PlayResponseService({ mediaProgressMemory, now: () => Date.parse('2026-12-01T12:00:00Z') });
    const { playbackReadService } = createPlaybackReadOperations({
      contentCatalog,
      contentIdResolver: { resolve: () => ({ source: 'libby', localId: 'loan' }) },
      contentQueryService,
      playResponseService,
      mediaProgressMemory,
      logger: { info() {}, warn() {}, debug() {} },
    });
    return { service: playbackReadService, calls };
  }

  it('plays the part heard last at its place, not the one furthest along', async () => {
    const { service, calls } = build({
      rows: [
        row(1, 1800, '2026-11-01T10:00:00Z'),
        row(2, 1500, '2026-11-02T10:00:00Z'),
        row(3, 300, '2026-11-03T10:00:00Z'),
      ],
      // The watchlist pick would be part 2 (in progress, highest percent).
      watchlistPick: book[1],
    });
    const result = await service.resolve({ compoundId: 'libby:loan' });
    expect(result.kind).toBe('found');
    expect(result.body).toMatchObject({ id: 'libby:loan-3', resume_position: 300 });
    expect(calls.resolvePlayables).toBe(1);
    expect(calls.query).toBe(0);
  });

  it('plays a finished book again from part 1 at 0, not at its old place', async () => {
    const { service, calls } = build({
      rows: [
        row(1, 1795, '2026-11-01T10:00:00Z'),
        row(2, 1800, '2026-11-02T10:00:00Z'),
        row(3, 1800, '2026-11-03T10:00:00Z'),
      ],
    });
    const result = await service.resolve({ compoundId: 'libby:loan' });
    expect(result.body.id).toBe('libby:loan-1');
    expect(result.body.resume_position).toBeUndefined();
    expect(calls.resolvePlayables).toBe(1);
  });

  it('shuffle on a book takes the same start and still resolves the parts once', async () => {
    const { service, calls } = build({
      rows: [row(1, 1800, '2026-11-01T10:00:00Z'), row(2, 600, '2026-11-02T10:00:00Z')],
    });
    const result = await service.resolve({ compoundId: 'libby:loan', shuffle: true });
    expect(result.body).toMatchObject({ id: 'libby:loan-2', resume_position: 600 });
    expect(calls.resolvePlayables).toBe(1);
  });

  it('a container that is not an ordered work keeps the watchlist pick, its parts resolved once', async () => {
    const album = book.map((p) => new PlayableItem({ ...p, metadata: { libraryKind: 'music' } }));
    const { service, calls } = build({
      items: album,
      rows: [row(1, 1800, '2026-11-01T10:00:00Z'), row(2, 1500, '2026-11-02T10:00:00Z'), row(3, 300, '2026-11-03T10:00:00Z')],
      watchlistPick: album[1],
    });
    const result = await service.resolve({ compoundId: 'libby:loan' });
    expect(result.body).toMatchObject({ id: 'libby:loan-2', resume_position: 1500 });
    expect(calls.query).toBe(1);
    expect(calls.resolvePlayables).toBe(1);
  });

  it('the part heard last, stopped early, resumes by the play\'s own audio floor (30 s), not the queue\'s', async () => {
    const { service } = build({
      rows: [row(1, 1800, '2026-11-01T10:00:00Z'), row(2, 90, '2026-11-02T10:00:00Z')],
    });
    const result = await service.resolve({ compoundId: 'libby:loan' });
    expect(result.body).toMatchObject({ id: 'libby:loan-2', resume_position: 90 });
  });

  it('an adapter that fails to resolve the parts is asked once more, then fails the play with its own error', async () => {
    const { service, calls } = build({
      resolvePlayables: async () => { throw new Error('libby down'); },
    });
    await expect(service.resolve({ compoundId: 'libby:loan' })).rejects.toThrow('libby down');
    expect(calls.resolvePlayables).toBe(2);
  });

  it('a transient resolve failure gets its second attempt and plays', async () => {
    let n = 0;
    const { service, calls } = build({
      resolvePlayables: async () => { n += 1; if (n === 1) throw new Error('blip'); return [...book]; },
    });
    const result = await service.resolve({ compoundId: 'libby:loan' });
    expect(result.kind).toBe('found');
    expect(calls.resolvePlayables).toBe(2);
  });
});

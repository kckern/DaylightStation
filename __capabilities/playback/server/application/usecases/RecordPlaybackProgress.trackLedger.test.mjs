/**
 * A Plex track's ledger row takes its kind, album and artist from the server's
 * own lookup, which is keyed by the report's `type`. Browsers reported Plex
 * songs as `type: 'files'` (AudioPlayer read a top-level `type` that Plex play
 * responses do not carry); the files source knows no `plex:` id, the lookup came
 * back empty and the row was written with kind null and no parents.
 */
import { describe, it, expect, vi } from 'vitest';
import { RecordPlaybackProgress } from './RecordPlaybackProgress.mjs';
import { MediaProgress } from '../../../../content-catalog/server/domain/entities/MediaProgress.mjs';
import { PlayLedgerRecorder } from '../../../../../__app_modules/media/media/server/application/PlayLedgerRecorder.mjs';

const plexTrack = {
  id: 'plex:9001', title: 'Test Song', type: null,
  metadata: { type: 'track', album: 'Test Album', albumId: '9000', artistId: '8000', grandparentTitle: 'Test Artist' },
};

function build() {
  const rows = [];
  const store = { append: async (row) => { rows.push(row); }, list: async () => rows };
  const logger = { info: vi.fn(), warn: vi.fn(), debug: vi.fn() };
  const useCase = new RecordPlaybackProgress({
    contentCatalog: {
      // The real gateway: an exact source name wins, whatever the id's prefix says.
      resolveSource: (source) => ({ source }),
      progressNamespace: async ({ source }) => (source === 'plex' ? 'plex/5_music' : source),
      getItem: async ({ source }, id) => (source === 'plex' && id === 'plex:9001' ? plexTrack : null),
      listNamespace: async () => null,
    },
    mediaProgressMemory: { findProgress: async () => null, saveProgress: async () => {} },
    playLedger: new PlayLedgerRecorder({ store, logger }),
    createMediaProgress: (props) => new MediaProgress(props),
    nowTimestamp: () => '2026-12-01 10:00:00',
    nowEpoch: () => Date.UTC(2026, 11, 1, 18),
    nowIso: () => '2026-12-01T18:00:00.000Z',
    logger,
  });
  return { useCase, rows };
}

const report = { assetId: 'plex:9001', seconds: 30, percent: 15, spotDeviceId: 'browser:test-screen',
  title: 'Test Song (Test Artist - Test Album)' };

describe('RecordPlaybackProgress ledger row for a Plex track', () => {
  it('records kind track with album and artist when the report names the plex source', async () => {
    const { useCase, rows } = build();
    await useCase.execute({ ...report, type: 'plex' });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      contentId: 'plex:9001', title: 'Test Song', kind: 'track',
      parentId: 'plex:9000', grandparentId: 'plex:8000',
    });
  });

  it('(the old browser report) finds nothing under files: kind null, no parents', async () => {
    const { useCase, rows } = build();
    await useCase.execute({ ...report, type: 'files' });
    expect(rows[0]).toMatchObject({ kind: null, parentId: null, grandparentId: null });
  });
});

describe('RecordPlaybackProgress passes the player session to the ledger', () => {
  function withLedger() {
    const ledger = { observe: vi.fn(async () => {}), end: vi.fn(async () => {}) };
    const session = { execute: vi.fn(async () => {}) };
    const useCase = new RecordPlaybackProgress({
      contentCatalog: { resolveSource: (source) => ({ source }), progressNamespace: async () => 'plex/5_music',
        getItem: async () => plexTrack, listNamespace: async () => null },
      mediaProgressMemory: { findProgress: async () => null, saveProgress: async () => {} },
      playLedger: ledger,
      reportPlaybackSession: session,
      createMediaProgress: (props) => new MediaProgress(props),
      nowTimestamp: () => '2026-12-01 10:00:00',
      nowEpoch: () => Date.UTC(2026, 11, 1, 18),
      nowIso: () => '2026-12-01T18:00:00.000Z',
      logger: { info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
    });
    return { useCase, ledger, session };
  }
  const phone = { type: 'plex', assetId: 'plex:9001', seconds: 30, percent: 15, spotDeviceId: 'fleet:phone' };

  it('on a progress report and on a stop', async () => {
    const { useCase, ledger, session } = withLedger();
    await useCase.execute({ ...phone, deviceId: 'phone', sessionId: 'phone-test01' });
    expect(ledger.observe).toHaveBeenCalledWith(expect.objectContaining({ deviceId: 'fleet:phone', sessionId: 'phone-test01' }));
    expect(session.execute).toHaveBeenCalledWith(expect.objectContaining({ surfaceId: 'phone', sessionId: 'phone-test01' }));
    await useCase.execute({ ...phone, sessionId: 'phone-test01', status: 'stopped' });
    expect(ledger.end).toHaveBeenCalledWith(expect.objectContaining({ deviceId: 'fleet:phone', sessionId: 'phone-test01' }));
  });

  it('as null when the report carries none (or an unusable one)', async () => {
    const { useCase, ledger } = withLedger();
    await useCase.execute(phone);
    await useCase.execute({ ...phone, sessionId: { not: 'a string' } });
    expect(ledger.observe.mock.calls.map(([arg]) => arg.sessionId)).toEqual([null, null]);
  });
});

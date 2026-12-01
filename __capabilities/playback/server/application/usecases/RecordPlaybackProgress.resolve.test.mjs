/**
 * A report whose `type` is the item's kind rather than a source (FitnessPlayer
 * and the keyboard skip fall back to it) still resolves its item by the
 * compound id's own prefix.
 */
import { describe, it, expect, vi } from 'vitest';
import { RecordPlaybackProgress } from "./RecordPlaybackProgress.mjs";
import { MediaProgress } from "../../../../content-catalog/server/domain/entities/MediaProgress.mjs";

function build(contentCatalog) {
  const rows = new Map();
  const memory = {
    findProgress: vi.fn(async (id) => rows.get(id) ?? null),
    saveProgress: vi.fn(async (state) => { rows.set(state.contentId, state); }),
  };
  const useCase = new RecordPlaybackProgress({
    contentCatalog,
    mediaProgressMemory: memory,
    createMediaProgress: (props) => new MediaProgress(props),
    nowTimestamp: () => '2026-12-01 07:15:00',
    nowEpoch: () => 0,
    nowIso: () => new Date(0).toISOString(),
    logger: { info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
  });
  return { useCase };
}

describe('RecordPlaybackProgress source resolution', () => {
  it('a files: video reported as type video resolves the files source', async () => {
    const files = { source: 'files', localId: 'test/clip.mp4' };
    const contentCatalog = {
      resolveSource: vi.fn(() => null),
      resolve: vi.fn((id) => (id.startsWith('files:') ? files : null)),
      progressNamespace: vi.fn(async () => 'files'),
      getItem: vi.fn(async () => ({ title: 'Test clip', type: 'video', metadata: {} })),
    };
    const { useCase } = build(contentCatalog);
    await useCase.execute({ type: 'video', assetId: 'files:test/clip.mp4', seconds: 30, percent: 10, spotDeviceId: 'fleet:test-tv' });
    expect(contentCatalog.resolveSource).toHaveBeenCalledWith('video', 'files:test/clip.mp4');
    expect(contentCatalog.resolve).toHaveBeenCalledWith('files:test/clip.mp4');
    expect(contentCatalog.getItem).toHaveBeenCalledWith(files, 'files:test/clip.mp4');
    expect(contentCatalog.progressNamespace).toHaveBeenCalledWith(files, 'files:test/clip.mp4');
  });

  it('a plex: id reported with its kind as type resolves the Plex source', async () => {
    const plex = { source: 'plex', localId: '1001' };
    const contentCatalog = {
      resolveSource: vi.fn(() => null),
      resolve: vi.fn((id) => (id.startsWith('plex:') ? plex : null)),
      progressNamespace: vi.fn(async () => 'plex'),
      getItem: vi.fn(async () => ({ title: 'Test item', type: 'episode', metadata: {} })),
    };
    const { useCase } = build(contentCatalog);
    await useCase.execute({ type: 'episode', assetId: 'plex:1001', seconds: 30, percent: 10, spotDeviceId: 'fleet:test-tv' });
    expect(contentCatalog.resolve).toHaveBeenCalledWith('plex:1001');
    expect(contentCatalog.getItem).toHaveBeenCalledWith(plex, 'plex:1001');
    expect(contentCatalog.progressNamespace).toHaveBeenCalledWith(plex, 'plex:1001');
  });

  it('keeps today\'s behaviour when neither the type nor the prefix resolves', async () => {
    const contentCatalog = {
      resolveSource: vi.fn(() => null),
      resolve: vi.fn(() => null),
      progressNamespace: vi.fn(),
      getItem: vi.fn(),
    };
    const { useCase } = build(contentCatalog);
    await useCase.execute({ type: 'https', assetId: 'https://example.test/a', seconds: 30, percent: 10, spotDeviceId: 'fleet:test-tv' });
    expect(contentCatalog.getItem).not.toHaveBeenCalled();
  });

  it('does not consult the prefix when the type resolves', async () => {
    const plex = { source: 'plex', localId: 'plex:1001' };
    const contentCatalog = {
      resolveSource: vi.fn(() => plex),
      resolve: vi.fn(),
      progressNamespace: vi.fn(async () => 'plex'),
      getItem: vi.fn(async () => null),
    };
    const { useCase } = build(contentCatalog);
    await useCase.execute({ type: 'plex', assetId: 'plex:1001', seconds: 30, percent: 10, spotDeviceId: 'fleet:test-tv' });
    expect(contentCatalog.resolve).not.toHaveBeenCalled();
    expect(contentCatalog.getItem).toHaveBeenCalledWith(plex, 'plex:1001');
  });
});

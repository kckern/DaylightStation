/**
 * A boot check for createMediaShare: it builds with fakes (no network, no
 * yt-dlp run), registers the `share:` source and answers a preview and a
 * recognised link through the same handler the app mounts.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMediaShare, createShareScreens } from './share.mjs';

const quiet = () => { const l = { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn(), child: () => l }; return l; };
const dirs = [];
afterEach(() => { while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true }); });

describe('createMediaShare', () => {
  it('wires the handler and registers the share: content source', () => {
    const dir = mkdtempSync(join(tmpdir(), 'share-compose-'));
    dirs.push(dir);
    const registered = [];
    const wired = createMediaShare({
      configService: { resolveServiceUrl: () => null, getHouseholdAppConfig: () => ({}) },
      contentRegistry: { register: (source, meta) => registered.push({ source, meta }), resolve: () => null },
      screens: { load: vi.fn(async () => ({ ok: true })), stop: vi.fn(async () => {}) },
      rootLogger: quiet(),
      env: { SHARE_LOCAL_DIR: dir },
    });
    try {
      expect(wired.handler.kind).toBe('video');
      expect(wired.handler.matches('https://youtu.be/dQw4w9WgXcQ')).toBe(true);
      expect(wired.handler.matches('https://example.com/x')).toBe(false);
      expect(registered).toHaveLength(1);
      expect(registered[0].source.source).toBe('share');
      expect(registered[0].meta).toEqual({ category: 'media', provider: 'share' });
      expect(typeof wired.handler.retry).toBe('function');
    } finally { wired.stop(); }
  });
});

describe('createShareScreens (what app.mjs hands the share handler)', () => {
  it('passes the load options through, so the share origin reaches WakeAndLoadService.execute', async () => {
    const wakeAndLoadService = { execute: vi.fn(async () => ({ ok: true })) };
    const screens = createShareScreens({ wakeAndLoadService, sessionControlService: { transport: vi.fn(), getSnapshot: vi.fn() } });
    const origin = { kind: 'share', device: 'phone', name: 'Sam' };
    await screens.load('tv', { play: 'share:s000000000001' }, { origin });
    expect(wakeAndLoadService.execute).toHaveBeenCalledWith('tv', { play: 'share:s000000000001' }, { origin });
  });

  it('reads what a screen plays from its session snapshot, and stops through the transport', async () => {
    const sessionControlService = {
      transport: vi.fn(async () => ({ ok: true })),
      getSnapshot: vi.fn((id) => (id === 'tv' ? { snapshot: { currentItem: { contentId: 'share:s000000000001' } } } : null)),
    };
    const screens = createShareScreens({ wakeAndLoadService: { execute: vi.fn() }, sessionControlService });
    expect(screens.current('tv')).toBe('share:s000000000001');
    expect(screens.current('office')).toBeNull();
    await screens.stop('tv');
    expect(sessionControlService.transport).toHaveBeenCalledWith('tv', expect.objectContaining({ action: 'stop' }));
  });
});

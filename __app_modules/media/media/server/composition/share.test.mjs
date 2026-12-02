/**
 * A boot check for createMediaShare: it builds with fakes (no network, no
 * yt-dlp run), registers the `share:` source and answers a preview and a
 * recognised link through the same handler the app mounts.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMediaShare, createShareScreens, sharePrefetchAhead } from './share.mjs';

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
      expect(wired.handler.kind).toBe('media');
      expect(wired.handler.matches('https://youtu.be/dQw4w9WgXcQ')).toBe(true);
      expect(wired.handler.matches('https://example.com/x')).toBe(false);
      expect(registered).toHaveLength(1);
      expect(registered[0].source.source).toBe('share');
      expect(registered[0].meta).toEqual({ category: 'media', provider: 'share' });
      expect(typeof wired.handler.retry).toBe('function');
    } finally { wired.stop(); }
  });

  it('a Libby link is recognised and previewed through the household\'s Libby client, and only when one is given', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'share-compose-'));
    dirs.push(dir);
    const deps = () => ({
      configService: { resolveServiceUrl: () => null, getHouseholdAppConfig: () => ({}) },
      contentRegistry: { register: () => {}, resolve: () => null },
      screens: { load: vi.fn(async () => ({ ok: true })), stop: vi.fn(async () => {}) },
      rootLogger: quiet(),
      env: { SHARE_LOCAL_DIR: dir },
    });
    const libbyClient = {
      sync: vi.fn(async () => ({
        loans: [{ id: '1', cardId: '7', websiteId: 42, type: { id: 'audiobook' }, title: 'A Book', firstCreatorName: 'An Author' }],
      })),
    };
    const withLibby = createMediaShare({ ...deps(), libbyClient });
    const without = createMediaShare(deps());
    try {
      expect(withLibby.handler.matches('https://share.libbyapp.com/title/1')).toBe(true);
      expect(withLibby.handler.matches('https://youtu.be/dQw4w9WgXcQ')).toBe(true);
      const preview = await withLibby.handler.preview('https://share.libbyapp.com/title/1');
      expect(preview).toMatchObject({ kind: 'audio', provider: 'libby', title: 'A Book', channel: 'An Author' });
      expect(libbyClient.sync).toHaveBeenCalledTimes(1);
      // Libby not configured: the link is not media's, so the router sends it on (to the Journal).
      expect(without.handler.matches('https://share.libbyapp.com/title/1')).toBe(false);
      expect(await without.handler.preview('https://share.libbyapp.com/title/1')).toBeNull();
    } finally { withLibby.stop(); without.stop(); }
  });

  it('a direct share\'s parts keep their place under their own source (the registry\'s adapter, by compound id)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'share-compose-'));
    dirs.push(dir);
    const registered = [];
    const libby = { source: 'libby', getStoragePath: vi.fn(() => 'libby') };
    const wired = createMediaShare({
      configService: { resolveServiceUrl: () => null, getHouseholdAppConfig: () => ({}) },
      contentRegistry: { register: (source) => registered.push(source), resolve: (id) => (id.startsWith('libby:') ? { adapter: libby, localId: id.slice(6) } : null) },
      screens: { load: vi.fn(async () => ({ ok: true })), stop: vi.fn(async () => {}) },
      rootLogger: quiet(),
      env: { SHARE_LOCAL_DIR: dir },
    });
    try {
      expect(registered[0].getStoragePath('libby:loan/1/2/part/a')).toBe('libby');
      expect(libby.getStoragePath).toHaveBeenCalledWith('libby:loan/1/2/part/a');
      expect(registered[0].getStoragePath('share:s0123456789ab')).toBe('share');
      expect(registered[0].getStoragePath('nowhere:1')).toBe('share');
    } finally { wired.stop(); }
  });

  it('an adapter with no getStoragePath keeps its parts under its own source name', () => {
    const dir = mkdtempSync(join(tmpdir(), 'share-compose-'));
    dirs.push(dir);
    const registered = [];
    const plain = { source: 'audiobooks' };
    const wired = createMediaShare({
      configService: { resolveServiceUrl: () => null, getHouseholdAppConfig: () => ({}) },
      contentRegistry: { register: (source) => registered.push(source), resolve: (id) => (id.startsWith('audiobooks:') ? { adapter: plain, localId: id.slice(11) } : null) },
      screens: { load: vi.fn(async () => ({ ok: true })), stop: vi.fn(async () => {}) },
      rootLogger: quiet(),
      env: { SHARE_LOCAL_DIR: dir },
    });
    try {
      expect(registered[0].getStoragePath('audiobooks:book/1/part/2')).toBe('audiobooks');
    } finally { wired.stop(); }
  });

  it('attaches the share\'s file lookup and list reader to the youtube: content source', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'share-compose-'));
    dirs.push(dir);
    const youtube = { attachShare: vi.fn() };
    // The index lives in the household data tree (it must survive a deploy), never in the container's temp folder.
    const getHouseholdPath = vi.fn((rel) => join(dir, 'household', rel));
    const wired = createMediaShare({
      configService: { resolveServiceUrl: () => null, getHouseholdAppConfig: () => ({}), getHouseholdPath },
      contentRegistry: { register: () => {}, resolve: () => null, get: (name) => (name === 'youtube' ? youtube : null) },
      screens: { load: vi.fn(async () => ({ ok: true })), stop: vi.fn(async () => {}) },
      rootLogger: quiet(),
      env: { SHARE_LOCAL_DIR: dir },
    });
    try {
      expect(getHouseholdPath).toHaveBeenCalledWith('share/file-index.yml');
      expect(youtube.attachShare).toHaveBeenCalledTimes(1);
      const { localFiles, lists } = youtube.attachShare.mock.calls[0][0];
      expect(typeof lists.read).toBe('function');
      // Nothing fetched yet: no file for any video (and asking fetches nothing).
      expect(await localFiles.find('dQw4w9WgXcQ')).toBeNull();
    } finally { wired.stop(); }
  });
});

describe('share/config.yml playlist.prefetchAhead', () => {
  it('is read from the config, 0..10, default 3', () => {
    expect(sharePrefetchAhead({ playlist: { prefetchAhead: 5 } })).toBe(5);
    expect(sharePrefetchAhead({ playlist: { prefetchAhead: 0 } })).toBe(0);
    expect(sharePrefetchAhead({ playlist: { prefetchAhead: 99 } })).toBe(3);
    expect(sharePrefetchAhead({})).toBe(3);
    expect(sharePrefetchAhead(null)).toBe(3);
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

  it('puts the share metadata on the load query as flat keys (a cold screen\'s URL carries them too)', async () => {
    const wakeAndLoadService = { execute: vi.fn(async () => ({ ok: true })) };
    const screens = createShareScreens({ wakeAndLoadService, sessionControlService: { transport: vi.fn(), getSnapshot: vi.fn() } });
    const origin = { kind: 'share', device: 'phone' };
    await screens.load('tv', { play: 'youtube:qr0f6t2UbOo' }, { origin, share: { jobId: 's000000000001' } });
    expect(wakeAndLoadService.execute).toHaveBeenLastCalledWith('tv', { play: 'youtube:qr0f6t2UbOo', shareJob: 's000000000001' }, { origin });
    await screens.load('tv', { queue: 'youtube:list/PLx', clearRest: true }, { origin, share: { playlist: 'pl-0000aaaa' } });
    expect(wakeAndLoadService.execute).toHaveBeenLastCalledWith('tv', { queue: 'youtube:list/PLx', clearRest: true, sharePlaylist: 'pl-0000aaaa' }, { origin });
  });

  it('reads what a screen plays from its session snapshot, and stops through the transport', async () => {
    const sessionControlService = {
      transport: vi.fn(async () => ({ ok: true })),
      getSnapshot: vi.fn((id) => ({
        tv: { snapshot: { currentItem: { contentId: 'youtube:qr0f6t2UbOo', share: { jobId: 's000000000001' } } } },
        den: { snapshot: { currentItem: { contentId: 'plex:1' } } },
      })[id] ?? null),
    };
    const screens = createShareScreens({ wakeAndLoadService: { execute: vi.fn() }, sessionControlService });
    // The content id AND the session's currentItem.share: a share is matched by its job, not by the id.
    expect(screens.current('tv')).toEqual({ contentId: 'youtube:qr0f6t2UbOo', share: { jobId: 's000000000001' } });
    expect(screens.current('den')).toEqual({ contentId: 'plex:1', share: null });
    expect(screens.current('office')).toBeNull();
    await screens.stop('tv');
    expect(sessionControlService.transport).toHaveBeenCalledWith('tv', expect.objectContaining({ action: 'stop' }));
  });
});

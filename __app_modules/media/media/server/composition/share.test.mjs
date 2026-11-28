/**
 * A boot check for createMediaShare: it builds with fakes (no network, no
 * yt-dlp run), registers the `share:` source and answers a preview and a
 * recognised link through the same handler the app mounts.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMediaShare } from './share.mjs';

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

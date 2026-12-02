import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createMediaPlayLedger } from './play-ledger.mjs';

// The composition itself, so a broken import or a wrong clock in it fails here
// rather than as a write_failed on every start in production.
describe('createMediaPlayLedger', () => {
  it('writes a start through the composed recorder and its day store', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'play-ledger-composition-'));
    const quiet = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), child() { return quiet; } };
    const configService = { getHouseholdPath: () => root };
    const { playLedger } = await createMediaPlayLedger({ configService, householdId: 'h1', rootLogger: quiet });
    const at = Date.now();
    const result = await playLedger.observe({
      deviceId: 'fleet:test-screen', contentId: 'plex:1', atEpoch: at,
      startedAt: new Date(at).toISOString(), localTime: '2026-12-01 10:00:00', metadata: { title: 'Test' },
    });
    expect(result).toEqual({ opened: true, written: true });
    expect(quiet.warn).not.toHaveBeenCalledWith('media.play-ledger.write_failed', expect.anything());
    fs.rmSync(root, { recursive: true, force: true });
  });
});

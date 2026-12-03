import { afterEach, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { YamlHomelineVolumeHoldStore } from './YamlHomelineVolumeHoldStore.mjs';

const roots = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

function storeAt(root) {
  return new YamlHomelineVolumeHoldStore({ configService: { getHouseholdPath: relative => path.join(root, relative) } });
}

describe('YamlHomelineVolumeHoldStore', () => {
  it('keeps held records across instances and removes one only for its own call', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'daylight-homeline-hold-'));
    roots.push(root);
    expect(storeAt(root).list()).toEqual([]);
    storeAt(root).put({ deviceId: 'tv', preCallVolume: 12, callId: 'c1', heldAt: 1000 });
    storeAt(root).put({ deviceId: 'den', preCallVolume: null, callId: 'c9', heldAt: 2000 });
    expect(storeAt(root).list()).toEqual([
      { deviceId: 'tv', preCallVolume: 12, callId: 'c1', heldAt: 1000 },
      { deviceId: 'den', preCallVolume: null, callId: 'c9', heldAt: 2000 },
    ]);
    storeAt(root).remove({ deviceId: 'tv', callId: 'stale' });
    expect(storeAt(root).list()).toHaveLength(2);
    storeAt(root).remove({ deviceId: 'tv', callId: 'c1' });
    expect(storeAt(root).list()).toEqual([{ deviceId: 'den', preCallVolume: null, callId: 'c9', heldAt: 2000 }]);
    expect(fs.existsSync(path.join(root, 'homeline/volume-holds.yml'))).toBe(true);
  });
});

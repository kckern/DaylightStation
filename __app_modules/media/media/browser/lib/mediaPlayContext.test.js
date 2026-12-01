import { describe, it, expect } from 'vitest';
import { mediaPlayContext, containerLaunch } from './mediaPlayContext.js';

describe('mediaPlayContext bounds (the ledger\'s own limits)', () => {
  it('caps the entry section and the launched-from name at 64 and its id at 96', () => {
    const ctx = mediaPlayContext({
      entry: { point: 'home', section: 's'.repeat(100), position: 1 },
      launchedFrom: { kind: 'album', id: 'i'.repeat(200), name: 'n'.repeat(200) },
    });
    expect(ctx.entry.section).toHaveLength(64);
    expect(ctx.launchedFrom.id).toHaveLength(96);
    expect(ctx.launchedFrom.name).toHaveLength(64);
  });
  it('caps a container named from its item the same way', () => {
    const from = containerLaunch('i'.repeat(200), { title: 'n'.repeat(200), type: 'album' });
    expect(from.id).toHaveLength(96);
    expect(from.name).toHaveLength(64);
  });
});

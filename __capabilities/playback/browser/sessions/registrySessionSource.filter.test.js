import { describe, it, expect, vi } from 'vitest';
vi.mock('../../../../frontend/src/lib/logging/Logger.js', () => ({ default: () => ({ child: () => ({ debug() {}, info() {}, warn() {} }) }) }));
import { createRegistrySessionSource } from './registrySessionSource.js';
import { createFilterStateStore } from './deviceFilterState.js';

const registry = () => ({ getCurrent: () => null, subscribe: () => () => {} });
const F = { contentId: 'plex:1', on: true, profile: 'family', level: 'machine', part: '9' };

describe('registrySessionSource filter', () => {
  it('snapshots carry the filter state while set, and omit it when null', () => {
    const filter = createFilterStateStore();
    const src = createRegistrySessionSource({ registry: registry(), ownerId: 'livingroom-tv', filter });
    expect(src.getSnapshot().filter).toBeUndefined();
    filter.set(F);
    expect(src.getSnapshot().filter).toEqual(F);
    filter.set(null);
    expect(src.getSnapshot().filter).toBeUndefined();
  });

  it('a change re-publishes once; an identical set does not', () => {
    const filter = createFilterStateStore();
    const src = createRegistrySessionSource({ registry: registry(), ownerId: 'livingroom-tv', filter });
    const onChange = vi.fn();
    const unsub = src.subscribe({ onChange });
    filter.set(F);
    filter.set({ ...F });
    expect(onChange).toHaveBeenCalledTimes(1);
    filter.set({ ...F, on: false });
    expect(onChange).toHaveBeenCalledTimes(2);
    unsub();
    filter.set(null);
    expect(onChange).toHaveBeenCalledTimes(2);
  });
});

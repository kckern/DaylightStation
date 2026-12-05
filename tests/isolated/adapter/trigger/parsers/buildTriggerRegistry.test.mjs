import { describe, it, expect } from 'vitest';
import { buildTriggerRegistry } from "../../../../../__capabilities/device-dispatch/server/adapters/parsers/buildTriggerRegistry.mjs";

describe('buildTriggerRegistry', () => {
  it('returns empty registry when no blobs supplied', () => {
    const result = buildTriggerRegistry({});
    expect(result).toEqual({ nfc: { locations: {}, tags: {} }, state: { locations: {} }, barcode: { locations: {} }, voice: { locations: {} }, phone: { locations: {}, codes: {} }, responses: {}, endpoints: {} });
  });

  it('builds a complete registry from all three blobs', () => {
    const result = buildTriggerRegistry({
      sources: {
        livingroom: { modality: 'nfc', target: 'livingroom-tv', action: 'play-next' },
        'livingroom-state': { modality: 'state', location: 'livingroom', target: 'livingroom-tv', states: { off: { action: 'clear' } } },
      },
      bindingsNfc: { '838e6806': { plex: 620707 } },
    });
    expect(result.nfc.locations.livingroom.target).toBe('livingroom-tv');
    expect(result.nfc.tags['838e6806'].global).toEqual({ plex: 620707 });
    expect(result.state.locations.livingroom.states.off).toEqual({ action: 'clear' });
  });

  it('passes the set of NFC reader IDs to the tags parser', () => {
    // This test catches the cross-reference: tags need to know which keys are
    // valid reader IDs for the override-block disambiguation.
    expect(() => buildTriggerRegistry({
      sources: {
        livingroom: { modality: 'nfc', target: 'tv' },
      },
      bindingsNfc: {
        'aabb': {
          plex: 1,
          livingrm: { shader: 'x' },  // typo
        },
      },
    })).toThrow(/livingrm.*not registered/i);
  });

  it('parses tags successfully when the override key matches a registered reader', () => {
    const result = buildTriggerRegistry({
      sources: {
        livingroom: { modality: 'nfc', target: 'tv' },
      },
      bindingsNfc: {
        'aabb': {
          plex: 1,
          livingroom: { shader: 'blackout' },
        },
      },
    });
    expect(result.nfc.tags['aabb'].overrides.livingroom).toEqual({ shader: 'blackout' });
  });

  it('handles the case where nfcTags is non-empty but nfcLocations is empty (no readers)', () => {
    // Edge case: a tag exists but no readers are configured. Tag without
    // overrides is fine; tag with any object-valued field would throw.
    const result = buildTriggerRegistry({
      bindingsNfc: { 'aabb': { plex: 1 } },
    });
    expect(result.nfc.tags['aabb'].global).toEqual({ plex: 1 });
  });
});

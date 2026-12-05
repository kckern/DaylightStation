import { describe, it, expect, vi } from 'vitest';
import { MediaPolicyInterceptor } from './MediaPolicyInterceptor.mjs';

const silent = { info() {}, warn() {}, error() {} };
const response = (contentId = 'plex:42', location = 'toy-room-phone') => ({ kind: 'content', location, target: 'speaker-grey', expression: { contentId } });
const ITEM = { source: 'plex', ratingKey: '42', librarySectionID: '7', title: 'Sing-Along' };

const make = ({ reader = { dial_plex: true }, lookupItem = async () => ITEM, gate = null, isListed } = {}) =>
  new MediaPolicyInterceptor({ readerFor: () => reader, isListed, lookupItem, gate, logger: silent });

describe('MediaPolicyInterceptor', () => {
  it('leaves readers without dial_plex or media_policy alone', async () => {
    const lookupItem = vi.fn();
    expect(await make({ reader: {}, lookupItem }).claim(response())).toBeNull();
    expect(await make({ reader: null, lookupItem }).claim(response())).toBeNull();
    expect(lookupItem).not.toHaveBeenCalled();
  });

  it('refuses a dialed item that does not exist, before anything wakes', async () => {
    const r = await make({ lookupItem: async () => null }).claim(response('plex:911'));
    expect(r).toMatchObject({ claimed: true, refused: true, reason: 'not_found', ok: false });
  });

  it('lets an existing dialed item through when no policy is set', async () => {
    expect(await make().claim(response())).toBeNull();
  });

  it('fails closed when the source cannot be asked or the lookup throws', async () => {
    expect((await make({ lookupItem: async () => undefined }).claim(response())).reason).toBe('cannot_check');
    expect((await make({ lookupItem: async () => { throw new Error('plex down'); } }).claim(response())).reason).toBe('lookup_failed');
  });

  it('applies the policy: allow passes, deny is refused', async () => {
    const reader = { dial_plex: true, media_policy: { plex: { auto_approved_libraries: [7] } } };
    const allow = { decide: vi.fn(async () => ({ effect: 'allow', reason: 'library' })) };
    expect(await make({ reader, gate: allow }).claim(response())).toBeNull();
    expect(allow.decide).toHaveBeenCalledWith(ITEM, reader.media_policy);
    const deny = { decide: async () => ({ effect: 'deny', reason: 'not_in_policy' }) };
    expect(await make({ reader, gate: deny }).claim(response())).toMatchObject({ refused: true, reason: 'not_allowed' });
  });

  it('refuses when a policy is declared but no gate is wired, or the gate throws', async () => {
    const reader = { media_policy: { auto_approved_libraries: [7] } };
    expect((await make({ reader }).claim(response())).reason).toBe('no_policy_gate');
    const broken = { decide: async () => { throw new Error('boom'); } };
    expect((await make({ reader, gate: broken }).claim(response())).reason).toBe('policy_failed');
  });

  it('trusts a listed code: any source, no lookup, no policy', async () => {
    const lookupItem = vi.fn(async () => undefined);
    const reader = { dial_plex: true, media_policy: { plex: { auto_approved_libraries: [7] } } };
    const r = await make({ reader, lookupItem, isListed: (loc, id) => id === 'abs:7f3c-uuid' }).claim(response('abs:7f3c-uuid'));
    expect(r).toBeNull();
    expect(lookupItem).not.toHaveBeenCalled();
  });

  it('checks a direct dial even when the code list cannot be read', async () => {
    const r = await make({ lookupItem: async () => null, isListed: () => { throw new Error('bad yaml'); } }).claim(response('plex:911'));
    expect(r?.reason).toBe('not_found');
  });
});

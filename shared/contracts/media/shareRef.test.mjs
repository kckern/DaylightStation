import { describe, it, expect } from 'vitest';
import { shareQuery, shareFromParams, itemShare, withItemShares, readItemShare, shareShapeErrors } from './shareRef.mjs';
import { validatePlayableItem } from './shapes.mjs';

describe('shareRef: a share as metadata beside the video\'s own id', () => {
  it('rides the load query as flat keys and comes back from the params', () => {
    expect(shareQuery({ jobId: 's000000000001' })).toEqual({ shareJob: 's000000000001' });
    expect(shareQuery({ playlist: 'pl-0000aaaa' })).toEqual({ sharePlaylist: 'pl-0000aaaa' });
    expect(shareQuery(null)).toEqual({});
    expect(shareQuery({ jobId: '../x y' })).toEqual({});
    expect(shareFromParams({ contentId: 'youtube:x', shareJob: 's000000000001' })).toEqual({ jobId: 's000000000001', playlist: null });
    expect(shareFromParams({ contentId: 'youtube:x' })).toBeNull();
  });

  it('each item a load produced carries it: a single share names the job, a playlist item its place', () => {
    expect(itemShare({ jobId: 's000000000001', playlist: null }, 0)).toEqual({ jobId: 's000000000001', playlist: null });
    expect(withItemShares([{ contentId: 'youtube:a' }, { contentId: 'youtube:b' }], { jobId: null, playlist: 'pl-0000aaaa' }, { kind: 'share', device: 'phone' }))
      .toEqual([
        // A shared item plays from its start (resume: false), as a share always has; a later menu play of the id resumes as usual.
        { contentId: 'youtube:a', resume: false, share: { jobId: null, playlist: { id: 'pl-0000aaaa', index: 0 }, origin: { kind: 'share', device: 'phone' } } },
        { contentId: 'youtube:b', resume: false, share: { jobId: null, playlist: { id: 'pl-0000aaaa', index: 1 }, origin: { kind: 'share', device: 'phone' } } },
      ]);
    // Only a share origin is kept (a routine or a device is not "who shared it").
    expect(itemShare({ jobId: 's000000000001', playlist: null }, 0, { kind: 'routine', name: 'x' })).not.toHaveProperty('origin');
  });

  it('reads an item\'s share defensively', () => {
    expect(readItemShare({ jobId: 's000000000001', playlist: null })).toEqual({ jobId: 's000000000001', playlist: null });
    expect(readItemShare({ jobId: null, playlist: { id: 'pl-0000aaaa', index: 2 } })).toEqual({ jobId: null, playlist: { id: 'pl-0000aaaa', index: 2 } });
    expect(readItemShare({ jobId: null, playlist: { id: 'pl-0000aaaa', index: -1 } })).toBeNull();
    expect(readItemShare('s000000000001')).toBeNull();
  });

  it('validates currentItem.share: a job or a playlist place; state and progress only while held', () => {
    const p = { contentId: 'youtube:qr0f6t2UbOo', format: 'video' };
    expect(validatePlayableItem({ ...p, share: { jobId: 's000000000001' } }).valid).toBe(true);
    expect(validatePlayableItem({ ...p, share: { jobId: null, playlist: { id: 'pl-0000aaaa', index: 1 } } }).valid).toBe(true);
    expect(validatePlayableItem({ ...p, share: { jobId: 's000000000001', state: 'downloading', progress: 0.4, origin: { kind: 'share' } } }).valid).toBe(true);
    expect(validatePlayableItem({ ...p, share: { jobId: null } }).valid).toBe(false);
    expect(validatePlayableItem({ ...p, share: { jobId: 's000000000001', progress: 2 } }).valid).toBe(false);
    expect(shareShapeErrors({ jobId: 's1', playlist: { id: 'pl-1' } })).toContain('PlayableItem.share.playlist: { id, index }');
  });
});

import { describe, expect, it, vi } from 'vitest';
import { GetContentFilter } from "../../../../__app_modules/media/media/server/application/content-filter/usecases/GetContentFilter.mjs";

describe('GetContentFilter', () => {
  it('requires a content-filter repository', () => {
    expect(() => new GetContentFilter()).toThrow('contentFilterRepository');
  });

  it('returns the complete cascade from the repository', async () => {
    const contentFilterRepository = {
      getEdl: vi.fn().mockResolvedValue({ cues: [{ id: 'c1' }] }),
      getRefinedEdl: vi.fn().mockResolvedValue(null),
      getProfile: vi.fn().mockResolvedValue({ name: 'family' }),
      getOverride: vi.fn().mockResolvedValue({ source: 'manual' }),
    };
    const useCase = new GetContentFilter({ contentFilterRepository });

    await expect(useCase.execute({ ratingKey: '349222', profileName: 'family' }))
      .resolves.toEqual({
        edl: { cues: [{ id: 'c1' }] },
        profile: { name: 'family' },
        override: { source: 'manual' },
        certification: { level: 'none', requires: 'machine', ready: false },
      });
    expect(contentFilterRepository.getEdl).toHaveBeenCalledWith('349222');
    expect(contentFilterRepository.getProfile).toHaveBeenCalledWith('family');
    expect(contentFilterRepository.getOverride).toHaveBeenCalledWith('349222');
  });

  it('does not load optional policy when the title has no EDL', async () => {
    const contentFilterRepository = {
      getEdl: vi.fn().mockResolvedValue(null),
      getProfile: vi.fn(),
      getOverride: vi.fn(),
    };
    const useCase = new GetContentFilter({ contentFilterRepository });

    await expect(useCase.execute({ ratingKey: '999999', profileName: 'family' }))
      .resolves.toEqual({ edl: null, profile: null, override: null });
    expect(contentFilterRepository.getProfile).not.toHaveBeenCalled();
    expect(contentFilterRepository.getOverride).not.toHaveBeenCalled();
  });

  it('serves the tag set\'s refined EDL in place of the raw one when it exists', async () => {
    const raw = { sourceRef: { workId: 12, tagSetId: 345 }, cues: [{ id: 'c1', in: 100 }] };
    const refined = { timebase: { clock: 'vidangel' }, cues: [{ id: 'c1', in: 100.123, precision: 'ms' }] };
    const contentFilterRepository = {
      getEdl: vi.fn().mockResolvedValue(raw),
      getRefinedEdl: vi.fn().mockResolvedValue(refined),
      getProfile: vi.fn().mockResolvedValue({ name: 'family' }),
      getOverride: vi.fn().mockResolvedValue(null),
    };
    const out = await new GetContentFilter({ contentFilterRepository }).execute({ ratingKey: '40417', profileName: 'family' });
    expect(out.edl).toBe(refined);
    expect(contentFilterRepository.getRefinedEdl).toHaveBeenCalledWith(raw); // the repository names the file by the EDL's source
  });

  it('falls back to the raw EDL when the tag set has no refined EDL', async () => {
    const raw = { sourceRef: { workId: 12, tagSetId: 345 }, cues: [] };
    const contentFilterRepository = {
      getEdl: vi.fn().mockResolvedValue(raw),
      getRefinedEdl: vi.fn().mockResolvedValue(null),
      getProfile: vi.fn().mockResolvedValue(null),
      getOverride: vi.fn().mockResolvedValue(null),
    };
    const out = await new GetContentFilter({ contentFilterRepository }).execute({ ratingKey: '40417', profileName: 'family' });
    expect(out.edl).toBe(raw);
  });

  it('reports readiness against the profile requirement', async () => {
    const refined = { certification: { level: 'machine' }, cues: [] };
    const repo = (profile) => ({
      getEdl: vi.fn().mockResolvedValue({ sourceRef: { workId: 1, tagSetId: 2 }, cues: [] }),
      getRefinedEdl: vi.fn().mockResolvedValue(refined),
      getProfile: vi.fn().mockResolvedValue(profile),
      getOverride: vi.fn().mockResolvedValue(null),
    });
    const run = (profile) => new GetContentFilter({ contentFilterRepository: repo(profile) }).execute({ ratingKey: '1', profileName: 'x' });
    expect((await run({})).certification).toEqual({ level: 'machine', requires: 'machine', ready: true });
    expect((await run({ requiresCertification: 'parent' })).certification.ready).toBe(false);
    expect((await run({ requiresCertification: 'none' })).certification.ready).toBe(true);
  });
});

import { describe, it, expect } from 'vitest';
import { readiness } from './readiness.mjs';

const word = { id: 'srt3000_2', type: 'mute', source: 'subtitles', precision: 'srt-line', in: 3.66, out: 3.71 };

describe('readiness', () => {
  it('a subtitles film filters before sign-off but is not certified until a parent signs off', () => {
    const rough = readiness({ source: 'subtitles', cues: [word] }, {}, {});
    expect(rough).toEqual({ level: 'none', requires: 'machine', ready: true });
    const machine = readiness({ source: 'subtitles', certification: { level: 'machine' }, cues: [word] }, {}, {});
    expect(machine).toEqual({ level: 'machine', requires: 'machine', ready: true });
    // Refined on the subtitles clock, a word still approximate: it keeps filtering.
    const refined = readiness({ source: 'subtitles', timebase: { clock: 'subtitles' }, certification: { level: 'none' }, cues: [word] }, {}, {});
    expect(refined).toEqual({ level: 'none', requires: 'machine', ready: true });
    const signed = readiness({ timebase: { clock: 'subtitles' }, certification: { level: 'parent' }, cues: [word] }, {}, {});
    expect(signed).toEqual({ level: 'parent', requires: 'machine', ready: true });
  });
  it('a household that asks for a parent sign-off waits for one, as for every film', () => {
    expect(readiness({ source: 'subtitles', cues: [word] }, { requiresCertification: 'parent' }, {}))
      .toEqual({ level: 'none', requires: 'parent', ready: false });
    expect(readiness({ source: 'subtitles', certification: { level: 'parent' }, cues: [word] }, { requiresCertification: 'parent' }, {}).ready).toBe(true);
  });
  it('other sources are unchanged', () => {
    expect(readiness({ source: 'vidangel', timebase: { clock: 'vidangel' }, certification: { level: 'machine' } }, {}, {}))
      .toEqual({ level: 'machine', requires: 'machine', ready: true });
    expect(readiness({ source: 'vidangel', cues: [word] }, {}, {})).toEqual({ level: 'none', requires: 'machine', ready: false });
    expect(readiness({ source: 'videoskip', cues: [word] }, {}, {}).ready).toBe(false);
    expect(readiness({ source: 'household', cues: [] }, {}, {}).ready).toBe(false);
    expect(readiness({ source: 'household', cues: [] }, {}, { addCues: [{ id: 'hand-a', source: 'household', type: 'mute', precision: 'ms', in: 1, out: 2 }] }).ready).toBe(true);
  });
});

import { describe, it, expect } from 'vitest';
import { textMetadata } from './textMetadata.mjs';

describe('textMetadata', () => {
  it('a talk: kind, picture, speaker, conference, no session unless given', () => {
    expect(textMetadata('talk:ldsgc/ldsgc202510/12', { speaker: 'By Elder Gary E. Stevenson • Of the Twelve', parentTitle: 'October 2025' }))
      .toEqual({ textKind: 'talk', picture: true, speaker: 'Elder Gary E. Stevenson', office: 'Of the Twelve', conference: 'October 2025' });
    expect(textMetadata('talk:x/y/1', { speaker: 'A', parentTitle: 'C', session: 'Saturday Morning' }).session).toBe('Saturday Morning');
  });
  it('a talk names its conference from the id, whatever parentTitle says', () => {
    // _getTalk derives parentTitle from the first id segment, which is the series for a three-segment id.
    expect(textMetadata('talk:ldsgc/ldsgc202504/21', { speaker: 'By Elder A', parentTitle: 'ldsgc' }).conference).toBe('April 2025');
    expect(textMetadata('talk:ldsgc202510/13', { speaker: 'By Elder A' }).conference).toBe('October 2025');
    expect(textMetadata('readalong:talks/ldsgc/ldsgc202510/12', { speaker: 'By Elder A' }))
      .toEqual({ textKind: 'talk', picture: true, speaker: 'Elder A', conference: 'October 2025' });
  });
  it('office only when the speaker line names one', () => {
    expect('office' in textMetadata('talk:ldsgc/ldsgc202510/12', { speaker: 'By Elder A' })).toBe(false);
    expect(textMetadata('talk:ldsgc/ldsgc202510/12', { speaker: 'By\u00a0Elder A  •  Of the Seventy ' }).office).toBe('Of the Seventy');
  });
  it('a talk with no speaker or conference carries neither', () => {
    expect(textMetadata('talk:x/y/1', {})).toEqual({ textKind: 'talk', picture: true });
  });
  it('scripture carries its reference', () => {
    expect(textMetadata('readalong:scripture/bom/sebom/34541', { reference: 'Alma 32' }, 'Alma 32'))
      .toEqual({ textKind: 'scripture', reference: 'Alma 32' });
    expect(textMetadata('readalong:scripture/bom/sebom/34541', {}, 'Alma 32').reference).toBe('Alma 32');
  });
  it('hymn and poem: kind only; anything else: nothing', () => {
    expect(textMetadata('singalong:hymn/5', {})).toEqual({ textKind: 'hymn' });
    expect(textMetadata('readalong:poetry/remedy/01', {})).toEqual({ textKind: 'poem' });
    expect(textMetadata('singalong:primary/2', {})).toEqual({});
    expect(textMetadata('plex:1', { speaker: 'x' })).toEqual({});
  });
});

describe('textMetadata conference of another series', () => {
  it('keeps the series name; General Conference is the month alone', () => {
    expect(textMetadata('talk:ldswc/ldswc202505/3', { speaker: 'By Sister A' }).conference).toBe("Women's Conference May 2025");
    expect(textMetadata('talk:ldsgc/ldsgc202510/12', { speaker: 'By Elder A' }).conference).toBe('October 2025');
  });
});

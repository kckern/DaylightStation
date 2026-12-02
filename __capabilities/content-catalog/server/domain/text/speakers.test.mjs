import { describe, it, expect } from 'vitest';
import { speakerName, speakerSlug } from './speakers.mjs';

describe('speakerName / speakerSlug', () => {
  it('a talk byline without its office title', () => {
    expect(speakerName('Elder Gary E. Stevenson')).toBe('Gary E. Stevenson');
    expect(speakerName('President Dallin H. Oaks')).toBe('Dallin H. Oaks');
    expect(speakerName('Sister Tamara W. Runia')).toBe('Tamara W. Runia');
    expect(speakerName('Bishop Gérald Caussé')).toBe('Gérald Caussé');
  });

  it('reads a raw speaker line too ("By …", " • office")', () => {
    expect(speakerName('By Elder Gary E. Stevenson • Of the Quorum of the Twelve Apostles')).toBe('Gary E. Stevenson');
  });

  it('one slug for one person whatever the title in front', () => {
    expect(speakerSlug('Elder Jeffrey R. Holland')).toBe('jeffrey-r-holland');
    expect(speakerSlug('President Jeffrey R. Holland')).toBe('jeffrey-r-holland');
    expect(speakerSlug('Bishop Gérald Caussé')).toBe('gerald-causse');
    expect(speakerSlug('')).toBe('');
  });
});

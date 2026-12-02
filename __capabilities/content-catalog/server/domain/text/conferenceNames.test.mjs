import { describe, it, expect } from 'vitest';
import { conferenceTitle, conferenceLabel } from './conferenceNames.mjs';

describe('conferenceTitle (the folder as a whole title)', () => {
  it('names the series and the month', () => {
    expect(conferenceTitle('ldsgc202510')).toBe('General Conference October 2025');
    expect(conferenceTitle('ldswc202505')).toBe("Women's Conference May 2025");
    expect(conferenceTitle('xyz202504')).toBe('xyz April 2025');
  });
  it('answers the folder for an undated folder, null for none', () => {
    expect(conferenceTitle('ldsgc')).toBe('ldsgc');
    expect(conferenceTitle('')).toBeNull();
    expect(conferenceTitle(null)).toBeNull();
  });
});

describe('conferenceLabel (a talk\'s conference, a browse row)', () => {
  it('General Conference is the month alone', () => {
    expect(conferenceLabel('ldsgc202510')).toBe('October 2025');
    expect(conferenceLabel('LDSGC202404')).toBe('April 2024');
  });
  it('another series keeps its name', () => {
    expect(conferenceLabel('ldswc202505')).toBe("Women's Conference May 2025");
    expect(conferenceLabel('xyz202504')).toBe('xyz April 2025');
  });
  it('null for an undated folder or a month that is not one', () => {
    expect(conferenceLabel('ldsgc')).toBeNull();
    expect(conferenceLabel('ldsgc202513')).toBeNull();
    expect(conferenceLabel(undefined)).toBeNull();
  });
});

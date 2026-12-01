import { describe, it, expect } from 'vitest';
import { canonicalTextId, textKindOf, isNonTalkTitle } from './textIds.mjs';

describe('textIds', () => {
  it.each([
    ['readalong:talks/ldsgc/ldsgc202510/12', 'talk:ldsgc/ldsgc202510/12'],
    ['talk:ldsgc/ldsgc202510/12', 'talk:ldsgc/ldsgc202510/12'],
    ['talk:ldsgc202510/26', 'talk:ldsgc/ldsgc202510/26'],
    ['readalong:talks/ldsgc202510/26', 'talk:ldsgc/ldsgc202510/26'],
    ['talk:LDSGC202510/26', 'talk:LDSGC202510/26'],
    ['talk:ldsgc/26', 'talk:ldsgc/26'],
    ['talk:ldsgc202510', 'talk:ldsgc202510'],
    ['talk:ldsgc', 'talk:ldsgc'],
    ['talk:2025/26', 'talk:2025/26'],
    ['hymn:5', 'singalong:hymn/5'],
    ['hymn:0005', 'singalong:hymn/5'],
    ['singalong:hymn/5', 'singalong:hymn/5'],
    ['singalong:hymn/0005', 'singalong:hymn/5'],
    ['poem:remedy/01', 'readalong:poetry/remedy/01'],
    ['scripture:bom/sebom/34541', 'readalong:scripture/bom/sebom/34541'],
    ['readalong:scripture/bom/sebom/34541', 'readalong:scripture/bom/sebom/34541'],
    ['singalong:primary/2', 'singalong:primary/2'],
    ['primary:2', 'primary:2'],
    ['plex:123', 'plex:123'],
    ['', ''],
    [null, ''],
    [undefined, ''],
  ])('%s → %s', (id, want) => expect(canonicalTextId(id)).toBe(want));

  it.each([
    ['readalong:scripture/bom/sebom/34541', 'scripture'],
    ['readalong:scripture/alma-32', 'scripture'],
    ['scripture:bom/sebom/34541', 'scripture'],
    ['talk:ldsgc/ldsgc202510/12', 'talk'],
    ['readalong:talks/ldsgc/x/1', 'talk'],
    ['readalong:poetry/remedy/01', 'poem'],
    ['poem:remedy/01', 'poem'],
    ['singalong:hymn/5', 'hymn'],
    ['hymn:5', 'hymn'],
    ['singalong:primary/2', null],
    ['primary:2', null],
    ['singalong:sacred/1', null],
    ['plex:1', null],
    ['readalong:talks', null],
    [null, null],
  ])('kind of %s is %s', (id, want) => expect(textKindOf(id)).toBe(want));

  it('knows the non-talk items of a conference by title prefix', () => {
    expect(isNonTalkTitle('Sustaining of General Authorities, Area Seventies, and General Officers')).toBe(true);
    expect(isNonTalkTitle('The Church Audit Department Report, 2024')).toBe(true);
    expect(isNonTalkTitle('Church Auditing Department Report')).toBe(true);
    expect(isNonTalkTitle('  statistical report, 2025 ')).toBe(true);
    expect(isNonTalkTitle('Blessed Are the Peacemakers')).toBe(false);
  });

  it('treats a session "Introduction" as a non-talk by exact title only', () => {
    expect(isNonTalkTitle('Introduction')).toBe(true);
    expect(isNonTalkTitle(' introduction ')).toBe(true);
    expect(isNonTalkTitle('Introduction to the Family Proclamation')).toBe(false);
  });

  it('a missing title is a talk', () => {
    expect(isNonTalkTitle(undefined)).toBe(false);
    expect(isNonTalkTitle('')).toBe(false);
  });
});

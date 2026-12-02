import { describe, it, expect } from 'vitest';
import { WORD_CATEGORIES, OTHER_CATEGORIES, SITUATION_GROUPS } from './categories.mjs';

describe('content-filter categories', () => {
  it('every situation leaf is a category the hand-part card offers', () => {
    const offered = new Set(OTHER_CATEGORIES.flatMap((g) => g.items.map((i) => i.value)));
    for (const g of SITUATION_GROUPS) for (const p of Object.keys(g.leaves || { [g.path]: 1 })) expect(offered.has(p)).toBe(true);
  });
  it('names the four situation groups with a yes/no statement and the offered labels', () => {
    expect(SITUATION_GROUPS.map((g) => g.key)).toEqual(['violence', 'frightening', 'sex', 'drugs']);
    expect(SITUATION_GROUPS.map((g) => g.path)).toEqual(['violence_blood_gore', 'frightening_intense', 'sex_any', 'alcohol_or_drug_use']);
    expect(Object.isFrozen(SITUATION_GROUPS)).toBe(true);
    for (const g of SITUATION_GROUPS) expect(typeof g.present).toBe('string');
    const sex = SITUATION_GROUPS.find((g) => g.key === 'sex');
    expect(Object.keys(sex.leaves)).toEqual(['sex_any/sexually_suggestive', 'sex_any/implied_not_shown', 'sex_any/sexual_assault']);
    expect(sex.leaves['sex_any/sexual_assault']).toBe('Sexual assault');
    expect(SITUATION_GROUPS.find((g) => g.key === 'frightening').leaves).toBeNull();
  });
  it('keeps the word categories', () => {
    expect(WORD_CATEGORIES[0].items.map((i) => i.value)).toContain('language/profanity');
  });
});

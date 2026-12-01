import { describe, it, expect } from 'vitest';
import { RelevanceScoringService } from './RelevanceScoringService.mjs';

const withMatch = (title, match) => ({ title, metadata: { match } });

describe('RelevanceScoringService: results that say how they matched', () => {
  it('passes "john 3:16" against the chapter titled "John 3" when it carries a reference match', () => {
    const chapter = withMatch('John 3', { kind: 'reference', verse: '16' });
    expect(RelevanceScoringService.matches(chapter, 'john 3:16')).toBe(true);
  });

  it('ranks reference > name > phrase > words, each above zero with no shared title word', () => {
    const query = 'after much labor';
    const scores = ['reference', 'heading', 'phrase', 'words']
      .map((kind) => RelevanceScoringService.score(withMatch('Alma 17', { kind }), query));
    expect(scores.every((s) => s > 0)).toBe(true);
    for (let i = 1; i < scores.length; i += 1) expect(scores[i]).toBeLessThan(scores[i - 1]);
  });

  it('puts a reference above an exact title and a text match below a name prefix', () => {
    const exact = RelevanceScoringService.score({ title: 'Alma 32' }, 'alma 32');
    const ref = RelevanceScoringService.score(withMatch('Alma 32', { kind: 'reference' }), 'alma 32');
    expect(ref).toBeGreaterThan(exact);
    const prefix = RelevanceScoringService.score({ title: 'Faith in Christ' }, 'faith in');
    const phrase = RelevanceScoringService.score(withMatch('Alma 32', { kind: 'phrase' }), 'faith in');
    expect(phrase).toBeLessThan(prefix);
  });

  it('ranks book and name matches between a reference and a phrase', () => {
    const s = (kind) => RelevanceScoringService.score(withMatch('X', { kind }), 'alma');
    expect(s('book')).toBeLessThan(s('reference'));
    expect(s('book')).toBeGreaterThan(s('name'));
    expect(s('name')).toBeGreaterThan(s('phrase'));
  });

  it('scores an unknown match kind by its title as before', () => {
    const odd = withMatch('Snakes & Arrows', { kind: 'mystery' });
    expect(RelevanceScoringService.score(odd, 'snakes and arrows'))
      .toBe(RelevanceScoringService.score({ title: 'Snakes & Arrows', metadata: {} }, 'snakes and arrows'));
  });

  it('a direct id match still wins over a reference', () => {
    const id = { title: 'x', _idMatch: true, metadata: { match: { kind: 'reference' } } };
    expect(RelevanceScoringService.score(id, 'x')).toBe(10000);
  });
});

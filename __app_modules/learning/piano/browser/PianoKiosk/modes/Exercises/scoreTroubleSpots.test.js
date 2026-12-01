import { describe, expect, it } from 'vitest';
import { badgeLabel, tallyWrongs, troubleSpots } from './scoreTroubleSpots.js';

const wrong = (eventId, midi = 61) => ({ type: 'wrong', eventId, midi });

describe('trouble spots: where and how many, never which pitches', () => {
  it('counts every wrong key against the note that was owed', () => {
    expect(tallyWrongs([wrong('n3'), wrong('n3', 62), wrong('n3', 63)])).toEqual({ n3: 3 });
  });
  it('splits wrongs across the notes they were owed against', () => {
    expect(tallyWrongs([wrong('n1'), wrong('n2'), wrong('n2'), { type: 'hit', eventId: 'n2' }])).toEqual({ n1: 1, n2: 2 });
  });
  it('ignores wrong keys with no owed note, and events that are not wrong', () => {
    expect(tallyWrongs([wrong(null), wrong(undefined), { type: 'ignored', reason: 'held_released' }, { type: 'hit', eventId: 'n1' }])).toEqual({});
  });
  it('a run with no wrong keys is all clean', () => {
    expect(troubleSpots({}, ['n1', 'n2', 'n3'])).toEqual({ clean: ['n1', 'n2', 'n3'], flagged: [] });
  });
  it('three wrongs on one note then success flag that note with 3, in score order', () => {
    expect(troubleSpots({ n3: 3, n1: 1 }, ['n1', 'n2', 'n3'])).toEqual({ clean: ['n2'], flagged: [{ id: 'n1', count: 1 }, { id: 'n3', count: 3 }] });
  });
  it('ignores tallies for notes that are not in the run', () => {
    expect(troubleSpots({ gone: 2 }, ['n1'])).toEqual({ clean: ['n1'], flagged: [] });
  });
  it('labels the circled count 1 to 9, then 9+', () => {
    expect([1, 2, 9, 10, 40].map(badgeLabel)).toEqual(['1', '2', '9', '9+', '9+']);
  });
});

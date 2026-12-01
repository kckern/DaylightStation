import { describe, it, expect } from 'vitest';
import { fitnessPlayContext, riderIdsOf } from './fitnessPlayContext.js';

describe('fitnessPlayContext', () => {
  it('always says the Fitness app played it', () => {
    expect(fitnessPlayContext()).toEqual({ surface: 'fitness', initiation: 'app' });
    expect(fitnessPlayContext({ launchContext: null, riderIds: [] })).toEqual({ surface: 'fitness', initiation: 'app' });
  });

  it('carries the launch context when the item has one', () => {
    const ctx = fitnessPlayContext({ launchContext: { type: 'playlist', id: '12345', title: 'Ride Mix', groupId: 'p1' } });
    expect(ctx.launchedFrom).toEqual({ kind: 'playlist', id: '12345', name: 'Ride Mix' });
  });

  it('leaves kind null and other fields null when the launch context is partial', () => {
    expect(fitnessPlayContext({ launchContext: { id: '9' } }).launchedFrom).toEqual({ kind: null, id: '9', name: null });
  });

  it('omits launchedFrom when the launch context names nothing', () => {
    expect(fitnessPlayContext({ launchContext: { type: 'show' } })).not.toHaveProperty('launchedFrom');
  });

  it('de-duplicates rider ids and keeps only non-empty strings', () => {
    const ctx = fitnessPlayContext({ riderIds: ['rider-a', 'rider-b', 'rider-a', 7, null, '', undefined] });
    expect(ctx.audience).toEqual(['rider-a', 'rider-b']);
  });
});

describe('riderIdsOf', () => {
  it('takes the profile id of each non-guest rider on the roster', () => {
    const roster = [
      { id: 'rider-a', profileId: 'rider-a' },
      { profileId: 'rider-b' },
      { id: 'guest-1', profileId: 'guest-1', isGuest: true },
      null,
      { name: 'no id' },
    ];
    expect(riderIdsOf(roster)).toEqual(['rider-a', 'rider-b']);
  });
  it('leaves out riders who have left (isActive false)', () => {
    const roster = [
      { profileId: 'rider-a', isActive: true },
      { profileId: 'rider-b', isActive: false },
      { profileId: 'rider-c' },
    ];
    expect(riderIdsOf(roster)).toEqual(['rider-a', 'rider-c']);
  });
  it('is empty for a missing roster', () => {
    expect(riderIdsOf(undefined)).toEqual([]);
  });
});

// watchLog.test.js
import { describe, it, expect } from 'vitest';
import { buildWatchLogPayload, pianoPlayContext, courseLaunchId } from './watchLog.js';

describe('buildWatchLogPayload', () => {
  it('computes percent and in_progress status mid-video', () => {
    const p = buildWatchLogPayload({ contentId: 'plex:9', title: 'L1', seconds: 30, duration: 120, reason: 'progress' });
    expect(p).toMatchObject({
      title: 'L1', type: 'plex', assetId: 'plex:9',
      seconds: 30, percent: 25, status: 'in_progress', naturalEnd: false,
      duration: 120, reason: 'progress',
    });
  });
  it('marks completed/naturalEnd at >=98%', () => {
    const p = buildWatchLogPayload({ contentId: 'plex:9', seconds: 119, duration: 120, reason: 'close' });
    expect(p.status).toBe('completed');
    expect(p.naturalEnd).toBe(true);
  });
  it('handles missing duration as none/0%', () => {
    const p = buildWatchLogPayload({ contentId: 'plex:9', seconds: 0, duration: 0, reason: 'close' });
    expect(p).toMatchObject({ percent: 0, status: 'none', naturalEnd: false });
  });
  it('omits userId/engaged when not supplied', () => {
    const p = buildWatchLogPayload({ contentId: 'plex:9', seconds: 30, duration: 120, reason: 'progress' });
    expect(p).not.toHaveProperty('userId');
    expect(p).not.toHaveProperty('engaged');
  });
  it('includes userId and engaged when supplied', () => {
    const p = buildWatchLogPayload({ contentId: 'plex:9', seconds: 30, duration: 120, reason: 'progress', userId: 'user_3', engaged: true });
    expect(p).toMatchObject({ userId: 'user_3', engaged: true });
  });
});

describe('buildWatchLogPayload practice', () => {
  it('carries practice only when given', async () => {
    const { buildWatchLogPayload: build } = await import('./watchLog.js');
    const base = { contentId: 'plex:1', seconds: 50, duration: 100 };
    expect(build(base).practice).toBeUndefined();
    const practice = { sittingId: 'a', humanNotes: 3, practiceNotes: 2, playedSec: 40, drillsPassed: 0 };
    expect(build({ ...base, practice }).practice).toEqual(practice);
  });
  it('marks the play as a Piano app play, with its course and pupil when known', () => {
    const p = buildWatchLogPayload({ contentId: 'plex:1', title: 'L', seconds: 10, duration: 100, userId: 'test-learner', course: { id: 'plex:675689', title: 'Test Course' } });
    expect(p.context).toEqual({ surface: 'piano', initiation: 'app', audience: ['test-learner'], launchedFrom: { kind: 'course', id: 'plex:675689', name: 'Test Course' } });
    expect(buildWatchLogPayload({ contentId: 'plex:1', seconds: 1, duration: 10 }).context).toEqual({ surface: 'piano', initiation: 'app' });
  });
  it('leaves the guest out of the audience', () => {
    expect(buildWatchLogPayload({ contentId: 'plex:1', seconds: 10, duration: 100, userId: 'guest' }).context)
      .toEqual({ surface: 'piano', initiation: 'app' });
  });
});

describe('pianoPlayContext', () => {
  it('names the pupil and the course', () => {
    expect(pianoPlayContext({ userId: 'test-learner', course: { id: 'plex:5', title: 'Test Course' } })).toEqual({
      surface: 'piano', initiation: 'app', audience: ['test-learner'],
      launchedFrom: { kind: 'course', id: 'plex:5', name: 'Test Course' },
    });
  });
  it('has no audience for the guest', () => {
    expect(pianoPlayContext({ userId: 'guest' })).toEqual({ surface: 'piano', initiation: 'app' });
  });
  it('names a collection by its title when there is no course', () => {
    expect(pianoPlayContext({ collection: 'Test Songs' }).launchedFrom)
      .toEqual({ kind: 'collection', id: null, name: 'Test Songs' });
  });
  it('is the same context the watch log sends', () => {
    const args = { userId: 'test-learner', course: { id: 'plex:5', title: 'Test Course' } };
    expect(buildWatchLogPayload({ contentId: 'plex:1', seconds: 10, duration: 100, ...args }).context).toEqual(pianoPlayContext(args));
  });
});

describe('courseLaunchId', () => {
  it('prefixes a bare course id with plex:', () => {
    expect(courseLaunchId('675689')).toBe('plex:675689');
  });
  it('keeps a course id that already has a namespace', () => {
    expect(courseLaunchId('plex:675689')).toBe('plex:675689');
    expect(courseLaunchId('files:lessons/a')).toBe('files:lessons/a');
  });
  it('is null without a course id', () => {
    expect(courseLaunchId(undefined)).toBeNull();
    expect(courseLaunchId('')).toBeNull();
  });
});

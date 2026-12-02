// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { PlayResponseService } from './PlayResponseService.mjs';

/** A play answer that resumes says when that place was heard (readalong spec 5.9, A16). */
describe('PlayResponseService: lastPlayedAt', () => {
  const svc = new PlayResponseService({
    mediaProgressMemory: null, timeZone: 'America/Los_Angeles', now: () => Date.parse('2026-11-27T12:00:00Z'),
  });
  const talk = { id: 'talk:ldsgc/ldsgc202510/12', resumable: true, mediaUrl: '/x', mediaType: 'audio', duration: 900 };
  const at = { contentId: talk.id, playhead: 404, duration: 900, lastPlayed: '2026-11-26 21:15:00' };

  it('beside resume_position, ISO with the household offset', () => {
    const r = svc.toPlayResponse(talk, at);
    expect(r.resume_position).toBe(404);
    expect(r.lastPlayedAt).toBe('2026-11-26T21:15:00-08:00');
  });

  it('absent when there is no resume position, no time, or resume is off', () => {
    expect('lastPlayedAt' in svc.toPlayResponse(talk, { ...at, playhead: 5 })).toBe(false);
    expect('lastPlayedAt' in svc.toPlayResponse(talk, { ...at, lastPlayed: null })).toBe(false);
    expect('lastPlayedAt' in svc.toPlayResponse(talk, at, { resume: false })).toBe(false);
    expect('lastPlayedAt' in svc.toPlayResponse({ ...talk, resumable: false }, at)).toBe(false);
    expect('lastPlayedAt' in svc.toPlayResponse(talk, null)).toBe(false);
  });
});

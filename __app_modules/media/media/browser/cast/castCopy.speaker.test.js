import { describe, it, expect } from 'vitest';
import { failureReason, speakerRefusal, speakerRefusalText } from './castCopy.js';

const speaker = (over = {}) => ({ targetId: 'speaker-grey', failedStep: 'load', ...over });

describe('refused plays to a hub speaker read plain words, never a code', () => {
  it('maps every hub and backend code to words', () => {
    expect(speakerRefusalText('contention')).toBe('The speaker is busy with another request');
    expect(speakerRefusalText('unknown_target')).toBe("The playback hub doesn't know this speaker");
    expect(speakerRefusalText('not-found')).toBe("The playback hub doesn't know this speaker");
    expect(speakerRefusalText('unreachable')).toBe("Couldn't reach the playback hub");
    for (const code of ['session_ended', 'not_allowed', 'not_playing', 'released', 'failed', 'not-set-up', 'unsupported-source']) {
      expect(speakerRefusalText(code)).toMatch(/^[A-Z]/);
      expect(speakerRefusalText(code)).not.toContain('_');
    }
  });

  it('shows the backend\'s words (the hub\'s message, or the plain text) for a refusal', () => {
    expect(speakerRefusal(speaker({ refusal: 'not_allowed', error: 'The upstairs speaker is off limits after nine.' })))
      .toBe('The upstairs speaker is off limits after nine.');
    expect(failureReason(speaker({ refusal: 'contention', error: 'The speaker is busy with another request' }), 'failed', 'speaker'))
      .toBe('The speaker is busy with another request');
  });

  it('a bare code as the error, or no error, reads the words for the code', () => {
    expect(speakerRefusal(speaker({ refusal: 'contention', error: 'contention' }))).toBe('The speaker is busy with another request');
    expect(speakerRefusal(speaker({ refusal: 'released', error: 'unknown' }))).toBe('The playback hub has let go of this speaker');
    expect(speakerRefusal(speaker({ error: 'unknown_target' }))).toBe("The playback hub doesn't know this speaker");
  });

  it('is nothing for a screen', () => {
    expect(speakerRefusal({ targetId: 'test-screen', error: 'contention' })).toBeNull();
  });
});

import { describe, it, expect } from 'vitest';
import { partState } from './partState.js';

const filtered = { id: 'cue:a', kind: 'words', effect: 'mute', acts: true, unsure: [], timing: 'refined' };

describe('partState', () => {
  it('a part with no verdict is Not reviewed', () => {
    expect(partState(filtered)).toEqual({ key: 'open', text: 'Not reviewed', tone: 'neutral', doubt: null });
  });
  it('a refine that could not vouch for the timing adds its doubt, in warning', () => {
    expect(partState({ ...filtered, timing: 'safe-window', unsure: ['refine-giveup'] })).toMatchObject({ key: 'open', text: 'Not reviewed · Word not found', tone: 'warn', doubt: 'Word not found' });
    expect(partState({ ...filtered, timing: 'safe-window', unsure: ['refine-weird'] })).toMatchObject({ text: 'Not reviewed · timing unsure', tone: 'warn', doubt: 'timing unsure' });
    expect(partState({ ...filtered, timing: 'safe-window', unsure: ['refine-giveup'] })).toMatchObject({ text: 'Not reviewed · Word not found', tone: 'warn', doubt: 'Word not found' });
  });
  it('approve is Kept filtered, done; a doubt stays but the tone stays done', () => {
    expect(partState({ ...filtered, verdict: { verdict: 'approve' } })).toEqual({ key: 'kept', text: 'Kept filtered', tone: 'done', doubt: null });
    expect(partState({ ...filtered, timing: 'rough', unsure: ['refine-giveup'], verdict: { verdict: 'approve' } }))
      .toMatchObject({ key: 'kept', text: 'Kept filtered · Word not found', tone: 'done' });
  });
  it('ignore is its own key', () => {
    expect(partState({ ...filtered, verdict: { verdict: 'ignore' } })).toMatchObject({ key: 'ignored', text: 'Ignored', tone: 'done' });
  });
  it('remove is Lets play', () => {
    expect(partState({ ...filtered, verdict: { verdict: 'remove' } })).toMatchObject({ key: 'lets-play', text: 'Lets play', tone: 'done' });
  });
  it('redo names its reason and warns', () => {
    expect(partState({ ...filtered, verdict: { verdict: 'redo', reason: 'edges' } })).toEqual({ key: 'redo', text: 'Redo: edges', tone: 'warn', doubt: null });
    expect(partState({ ...filtered, verdict: { verdict: 'redo' } })).toMatchObject({ key: 'redo', text: 'Redo', tone: 'warn' });
  });
  it('a part in a refine says so', () => {
    expect(partState(filtered, { refining: 'Refining…' })).toMatchObject({ key: 'refining', text: 'Refining…', tone: 'busy' });
  });
  it('a part that plays is Plays, quiet', () => {
    expect(partState({ ...filtered, acts: false, effect: 'off', why: 'settings' })).toEqual({ key: 'plays', text: 'Plays', tone: 'quiet', doubt: null });
  });
});

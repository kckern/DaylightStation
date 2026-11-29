import { describe, it, expect } from 'vitest';
import { endOfQueueChoicesFor, endOfQueueStatusText } from './EndOfQueueChoice.jsx';

const values = (controls) => endOfQueueChoicesFor(controls).map((c) => c.value);

describe('EndOfQueueChoice: what the target can do when the queue ends', () => {
  it('offers Turn off only where the screen publishes it', () => {
    expect(values({ endOfQueue: 'stop' })).toEqual(['stop', 'repeat', 'similar']);
    expect(values({ endOfQueue: 'stop', endOfQueueModes: ['stop', 'repeat', 'similar'] })).toEqual(['stop', 'repeat', 'similar']);
    expect(values({ endOfQueue: 'off', endOfQueueModes: ['stop', 'repeat', 'similar', 'off'] })).toEqual(['stop', 'repeat', 'similar', 'off']);
    expect(values(null)).toEqual(['stop', 'repeat', 'similar']);
  });

  it('always shows the current choice, even one the list omits', () => {
    expect(values({ endOfQueue: 'off' })).toContain('off');
  });

  it('says what happened at the end', () => {
    expect(endOfQueueStatusText({ code: 'TURNED_OFF' })).toBe('Played through, so the screen was turned off');
    expect(endOfQueueStatusText({ code: 'TURN_OFF_FAILED', message: 'Could not turn the screen off' })).toBe('Could not turn the screen off');
  });
});

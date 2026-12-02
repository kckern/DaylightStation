import { describe, it, expect } from 'vitest';
import { lockedControls } from './lockedControls.js';

describe('lockedControls', () => {
  it('nothing is locked when the snapshot says nothing', () => {
    expect([...lockedControls(null)]).toEqual([]);
    expect([...lockedControls({ config: {} })]).toEqual([]);
  });
  it('reads the known names and ignores the rest', () => {
    expect([...lockedControls({ config: { locked: ['shuffle', 'rate', 'teleport'] } })]).toEqual(['shuffle', 'rate']);
  });
});

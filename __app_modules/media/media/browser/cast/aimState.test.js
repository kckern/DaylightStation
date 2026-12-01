import { describe, it, expect } from 'vitest';
import { restoreAimState, storedAim } from "./aimState.js";

describe('restoreAimState', () => {
  it('a browser with nothing stored starts on This device', () => {
    expect(restoreAimState(null)).toEqual({ state: { mode: 'transfer', targetIds: [], here: true }, restored: false, migrated: false });
    expect(restoreAimState('{not-json').state.here).toBe(true);
  });

  it('keeps a stored aim with no expiry, whatever its age', () => {
    const raw = JSON.stringify({ mode: 'fork', targetIds: ['office', 'office', ''], activityAt: 1, exemptionStartedAt: 5 });
    expect(restoreAimState(raw)).toEqual({ state: { mode: 'fork', targetIds: ['office'], here: false }, restored: true, migrated: false });
  });

  it('migrates an old unaimed record to This device, once (the record written back says This device)', () => {
    const old = restoreAimState(JSON.stringify({ targetIds: [], here: false }));
    expect(old).toMatchObject({ state: { targetIds: [], here: true }, migrated: true });
    const again = restoreAimState(JSON.stringify(storedAim(old.state)));
    expect(again).toMatchObject({ state: { here: true }, migrated: false });
    expect(restoreAimState(JSON.stringify({ targetIds: ['tv'], here: true })).state.here).toBe(false);
  });
});

describe('storedAim', () => {
  it('writes only the aim', () => {
    expect(storedAim({ mode: 'transfer', targetIds: ['tv'], here: true, picked: true })).toEqual({ mode: 'transfer', targetIds: ['tv'], here: false });
  });
});

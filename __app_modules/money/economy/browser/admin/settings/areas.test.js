import { describe, it, expect } from 'vitest';
import { SETTINGS_AREAS } from '../../../server/domain/market/settingsDraft.mjs';
import { AREAS } from './areas.js';

describe('settings areas', () => {
  it('the browser tabs own exactly the keys the server lets each area edit', () => {
    const browser = Object.fromEntries(AREAS.filter((a) => a.id !== 'earning').map((a) => [a.id, a.keys]));
    expect(browser).toEqual(Object.fromEntries(Object.entries(SETTINGS_AREAS).map(([k, v]) => [k, [...v]])));
  });
});

import { describe, expect, it } from 'vitest';
import { deviceWords } from './deviceWords.mjs';

describe('deviceWords', () => {
  it('lower-cases every capitalised word', () => {
    expect(deviceWords('Garage Floodlight', 'on')).toBe("The garage floodlight didn't turn on");
  });
  it('leaves acronyms alone', () => {
    expect(deviceWords('Living Room TV', 'off')).toBe("The living room TV didn't turn off");
    expect(deviceWords('TV', 'on', 'offline')).toBe("The TV didn't turn on: offline");
  });
  it('falls back to "device"', () => {
    expect(deviceWords('', 'on')).toBe("The device didn't turn on");
  });
});

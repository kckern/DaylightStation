import { describe, it, expect } from 'vitest';
import { redact, deduper, triggerUrl } from './phone-dial.cli.mjs';

describe('helpers', () => {
  it('redacts credentials', () => {
    expect(redact('Proxy-Authorization: Digest response="abc"\nVia: x')).toBe('Proxy-Authorization: [redacted]\nVia: x');
  });
  it('drops a resent INVITE but accepts a later redial', () => {
    let t = 0;
    const fresh = deduper(1000, () => t);
    expect([fresh('42'), fresh('42')]).toEqual([true, false]);
    t = 5000;
    expect(fresh('42')).toBe(true);
  });
  it('is a dry run unless live', () => {
    expect(triggerUrl('http://app.test/', 'den', '42', false)).toBe('http://app.test/api/v1/trigger/den/phone/42?dryRun=1');
    expect(triggerUrl('http://app.test', 'den', '42', true)).toBe('http://app.test/api/v1/trigger/den/phone/42');
  });
});

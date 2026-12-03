import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock("../logging/mediaLog.js", () => {
  const stub = new Proxy({}, { get: (t, k) => (t[k] ??= vi.fn()) });
  return { default: stub, mediaLog: stub };
});

import mediaLog from "../logging/mediaLog.js";
import { logIntentEvent } from "./intentLog.js";

beforeEach(() => { vi.clearAllMocks(); });

describe('logIntentEvent', () => {
  it('keeps a refusal\'s code', () => {
    logIntentEvent({ type: 'contradicted', deviceId: 'office', control: 'item', target: { queueItemId: 'q2' }, actual: null, ms: 40, reason: 'refused', code: 'DENIED' });
    expect(mediaLog.peekIntentContradicted).toHaveBeenCalledWith(expect.objectContaining({ reason: 'refused', code: 'DENIED' }));
  });

  it('keeps who changed it elsewhere, by name only', () => {
    logIntentEvent({ type: 'closed', deviceId: 'office', control: 'playState', target: 'playing', actual: 'paused', ms: 900, outcome: 'changed-elsewhere', origin: { name: 'Kitchen', deviceId: 'kitchen' } });
    expect(mediaLog.peekIntentClosed).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'changed-elsewhere', origin: 'Kitchen' }));
  });

  it('adds neither when absent', () => {
    logIntentEvent({ type: 'closed', deviceId: 'office', control: 'volume', target: 40, actual: 40, ms: 300, outcome: 'matched' });
    const [payload] = mediaLog.peekIntentClosed.mock.calls[0];
    expect(payload).not.toHaveProperty('code');
    expect(payload).not.toHaveProperty('origin');
  });
});

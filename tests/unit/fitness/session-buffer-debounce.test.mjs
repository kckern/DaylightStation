import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock the Logger to prevent side effects
vi.doMock('#frontend/lib/logging/Logger.js', () => ({
  default: () => ({
    debug: vi.fn(), info: vi.fn(), warn: vi.fn(),
    error: vi.fn(), sampled: vi.fn()
  }),
  getLogger: () => ({
    debug: vi.fn(), info: vi.fn(), warn: vi.fn(),
    error: vi.fn(), sampled: vi.fn()
  })
}));

// The final save and the live-session lease release are network calls.
vi.doMock('#frontend/lib/api.mjs', () => ({
  DaylightAPI: vi.fn(() => Promise.resolve({})),
  default: vi.fn(() => Promise.resolve({})),
}));

/**
 * The session-end cooldown between an automatic session end and the next
 * auto-start from the pre-session HR buffer.
 *
 * History: this began as a 5 s per-instance debounce (`_lastSessionEndTime`).
 * 2026-03-17 replaced it with a configurable cooldown
 * (`FITNESS_TIMEOUTS.sessionEndCooldown`, default 10 min) kept at MODULE scope
 * so it survives the FitnessSession being recreated on a remount: a strap left
 * on after a workout must not start a duplicate session when the screen is
 * re-entered. A deliberate end (manual, user_initiated, force_break) does not
 * arm it, so a genuinely new workout may begin straight away.
 *
 * `_maybeStartSessionFromBuffer()` must refuse to buffer or start while the
 * cooldown runs, and start as normal once it has passed.
 */

let FitnessSession;
let setFitnessTimeouts;
let getFitnessTimeouts;

// The cooldown timestamp is module state, so every test gets a fresh module.
beforeEach(async () => {
  vi.resetModules();
  const mod = await import("../../../__app_modules/wellness/fitness/browser/hooks/fitness/FitnessSession.js");
  FitnessSession = mod.FitnessSession;
  setFitnessTimeouts = mod.setFitnessTimeouts;
  getFitnessTimeouts = mod.getFitnessTimeouts;
});

afterEach(() => {
  vi.useRealTimers();
});

/**
 * A minimal stub holding the fields _maybeStartSessionFromBuffer relies on,
 * with the real prototype method bound to it. The resume check is the start
 * path; the stub records that it ran and starts a session.
 */
function createBufferStub() {
  const stub = {
    sessionId: null,
    _preSessionBuffer: [],
    _bufferThresholdMet: false,
    _preSessionThreshold: 3,
    _lastPreSessionLogAt: 0,
    _lastRejectionLogAt: 0,
    _isValidPreSessionSample: vi.fn(() => true),
    _startWithResumeCheck: vi.fn(function () { stub.sessionId = 'fs_new'; }),
    _log: vi.fn(),
  };
  stub._maybeStartSessionFromBuffer = FitnessSession.prototype._maybeStartSessionFromBuffer.bind(stub);
  return stub;
}

const SAMPLE = { deviceId: 'd1', heartRate: 120, data: { ComputedHeartRate: 120 } };

/** Two buffered samples, so the next valid sample meets the threshold of 3. */
function primeBuffer(stub, now) {
  stub._preSessionBuffer = [
    { deviceId: 'd1', timestamp: now - 2000 },
    { deviceId: 'd1', timestamp: now - 1000 },
  ];
}

/** Arm (or not) the module cooldown through the real endSession path. */
function endARealSession(reason, at) {
  vi.useFakeTimers({ now: at, toFake: ['Date'] });
  const session = new FitnessSession();
  session.sessionId = 'fs_previous';
  session.startTime = at - 20 * 60 * 1000;
  expect(session.endSession(reason)).toBe(true);
  expect(session.sessionId).toBeNull();
  vi.useRealTimers();
}

describe('Session-end cooldown before the next buffer auto-start', () => {
  it('defaults to ten minutes', () => {
    expect(getFitnessTimeouts().sessionEndCooldown).toBe(600000);
  });

  it('starts a session when no session has ended yet', () => {
    const now = Date.now();
    const stub = createBufferStub();
    primeBuffer(stub, now);

    expect(stub._maybeStartSessionFromBuffer(SAMPLE, now)).toBe(true);
    expect(stub._startWithResumeCheck).toHaveBeenCalledWith('buffer_threshold_met');
    expect(stub._preSessionBuffer).toHaveLength(0);
  });

  it('refuses to start within the cooldown after an automatic end', () => {
    const endedAt = 1_800_000_000_000;
    endARealSession('inactivity', endedAt);
    const stub = createBufferStub();
    const now = endedAt + 2000;
    primeBuffer(stub, now);

    expect(stub._maybeStartSessionFromBuffer(SAMPLE, now)).toBe(false);
    expect(stub._startWithResumeCheck).not.toHaveBeenCalled();
    expect(stub.sessionId).toBeNull();
  });

  it('still refuses 1 ms before the cooldown ends', () => {
    const endedAt = 1_800_000_000_000;
    endARealSession('empty_roster', endedAt);
    const stub = createBufferStub();
    const now = endedAt + getFitnessTimeouts().sessionEndCooldown - 1;
    primeBuffer(stub, now);

    expect(stub._maybeStartSessionFromBuffer(SAMPLE, now)).toBe(false);
    expect(stub._startWithResumeCheck).not.toHaveBeenCalled();
  });

  it('starts once exactly the cooldown has elapsed (boundary inclusive)', () => {
    const endedAt = 1_800_000_000_000;
    endARealSession('inactivity', endedAt);
    const stub = createBufferStub();
    const now = endedAt + getFitnessTimeouts().sessionEndCooldown;
    primeBuffer(stub, now);

    expect(stub._maybeStartSessionFromBuffer(SAMPLE, now)).toBe(true);
    expect(stub._startWithResumeCheck).toHaveBeenCalledTimes(1);
  });

  it('does not buffer samples during the cooldown', () => {
    const endedAt = 1_800_000_000_000;
    endARealSession('inactivity', endedAt);
    const stub = createBufferStub();

    stub._maybeStartSessionFromBuffer(SAMPLE, endedAt + 1000);

    // The cooldown guard returns before the buffer push, so leftover HR from
    // the strap that was just taken off never counts toward a new session.
    expect(stub._preSessionBuffer).toHaveLength(0);
    expect(stub._isValidPreSessionSample).not.toHaveBeenCalled();
  });

  it('a deliberate end does not arm the cooldown', () => {
    const endedAt = 1_800_000_000_000;
    endARealSession('manual', endedAt);
    const stub = createBufferStub();
    const now = endedAt + 2000;
    primeBuffer(stub, now);

    expect(stub._maybeStartSessionFromBuffer(SAMPLE, now)).toBe(true);
    expect(stub._startWithResumeCheck).toHaveBeenCalledTimes(1);
  });

  it('honours a configured cooldown length', () => {
    setFitnessTimeouts({ sessionEndCooldown: 5000 });
    const endedAt = 1_800_000_000_000;
    endARealSession('inactivity', endedAt);

    const early = createBufferStub();
    primeBuffer(early, endedAt + 4999);
    expect(early._maybeStartSessionFromBuffer(SAMPLE, endedAt + 4999)).toBe(false);

    const late = createBufferStub();
    primeBuffer(late, endedAt + 5000);
    expect(late._maybeStartSessionFromBuffer(SAMPLE, endedAt + 5000)).toBe(true);
  });
});

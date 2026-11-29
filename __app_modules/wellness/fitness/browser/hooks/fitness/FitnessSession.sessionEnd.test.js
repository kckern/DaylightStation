import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Edges faked: the HTTP client (the save and live-session calls) and the clock.
// Everything between an HR packet and the final save is the real FitnessSession.
vi.mock("../../../../../../frontend/src/lib/api.mjs", () => ({ DaylightAPI: vi.fn().mockResolvedValue({}) }));

const { DaylightAPI } = await import("../../../../../../frontend/src/lib/api.mjs");
const { FitnessSession, getFitnessTimeouts } = await import("./FitnessSession.js");

const MIN = 60_000;

const hrSample = (deviceId, hr) => ({
  deviceId, type: 'heart_rate', profile: 'heart_rate', heartRate: hr,
  data: { heartRate: hr }, timestamp: Date.now(),
});

// The session lives inside FitnessProvider, which prunes stale devices every
// 3 s for the provider's whole life (FitnessContext.jsx). Reproduce that caller
// so device removal happens the way it does on the garage display.
function mountLikeProvider(session) {
  return setInterval(() => session.deviceManager.pruneStaleDevices(getFitnessTimeouts()), 3000);
}

async function startWorkout(session, deviceId = '1001') {
  session.setKioskMode(true);
  session.setPendingContentId('plex:demo');
  for (let i = 0; i < 4 && !session.sessionId; i++) {
    session.ingestData(hrSample(deviceId, 120));
    await vi.advanceTimersByTimeAsync(1000);
  }
  if (!session.sessionId) throw new Error('session did not start');
  return session.sessionId;
}

async function rideFor(session, ms, deviceId = '1001', hr = 130) {
  for (let t = 0; t < ms; t += 1000) {
    session.ingestData(hrSample(deviceId, hr));
    await vi.advanceTimersByTimeAsync(1000);
  }
}

function finalSaves() {
  return DaylightAPI.mock.calls
    .filter(([path]) => path === 'api/v1/fitness/save_session')
    .map(([, body]) => body.sessionData);
}

describe('FitnessSession: how a workout ends', () => {
  let session;
  let pruneTimer;
  let ended;
  let day = 0;

  beforeEach(() => {
    vi.useFakeTimers();
    // A fresh day per test: an automatic end arms a module-scope cooldown
    // (sessionEndCooldown, 10 min) that outlives the instance, by design.
    day += 1;
    vi.setSystemTime(new Date(2026, 2, day, 6, 0, 0));
    localStorage.clear();
    DaylightAPI.mockClear();
    session = new FitnessSession();
    pruneTimer = mountLikeProvider(session);
    ended = [];
    session.onSessionEnded((sessionId, reason) => ended.push({ sessionId, reason, at: Date.now() }));
  });

  afterEach(() => {
    clearInterval(pruneTimer);
    session?.endSession?.('manual');
    vi.useRealTimers();
  });

  it('a silent strap keeps the workout open through a break shorter than the remove window', async () => {
    const id = await startWorkout(session);
    await rideFor(session, 2 * MIN);
    await vi.advanceTimersByTimeAsync(20 * MIN); // a long break: nothing arrives
    expect(ended).toEqual([]);
    expect(session.sessionId).toBe(id);
  });

  it('ends as empty_roster once the strap has been gone past the remove window plus the empty-roster grace', async () => {
    const { remove, emptySession } = getFitnessTimeouts();
    const id = await startWorkout(session);
    await rideFor(session, 2 * MIN);
    const lastPacket = Date.now();

    await vi.advanceTimersByTimeAsync(remove + emptySession + 30_000);

    expect(ended).toHaveLength(1);
    expect(ended[0].sessionId).toBe(id);
    expect(ended[0].reason).toBe('empty_roster');
    // Not before the remove window has passed (a break is not an end)…
    expect(ended[0].at - lastPacket).toBeGreaterThanOrEqual(remove);
    // …and promptly once the roster has stayed empty for the grace.
    expect(ended[0].at - lastPacket).toBeLessThanOrEqual(remove + emptySession + 15_000);
    expect(session.sessionId).toBeNull();
  });

  it('an automatic end saves the session unfinalized, so a reload may resume it', async () => {
    const { remove, emptySession } = getFitnessTimeouts();
    const id = await startWorkout(session);
    await rideFor(session, 2 * MIN);
    await vi.advanceTimersByTimeAsync(remove + emptySession + 30_000);
    expect(ended.map((e) => e.reason)).toEqual(['empty_roster']);

    const last = finalSaves().at(-1);
    expect(last.sessionId).toBe(id);
    expect(last.endReason).toBe('empty_roster');
    expect(last.finalized).toBe(false);
  });

  it('a strap that returns during the break keeps the same workout going', async () => {
    const id = await startWorkout(session);
    await rideFor(session, 2 * MIN);
    await vi.advanceTimersByTimeAsync(25 * MIN);
    await rideFor(session, MIN);
    await vi.advanceTimersByTimeAsync(15 * MIN); // 40 min after the first silence, 15 after the last packet
    expect(ended).toEqual([]);
    expect(session.sessionId).toBe(id);
  });

  it('a deliberate end saves the session finalized with its reason and notifies once', async () => {
    const id = await startWorkout(session);
    await rideFor(session, 2 * MIN);

    expect(session.endSession('user_initiated')).toBe(true);
    await vi.advanceTimersByTimeAsync(0); // the final save is queued behind any in-flight autosave

    expect(ended).toEqual([expect.objectContaining({ sessionId: id, reason: 'user_initiated' })]);
    const last = finalSaves().at(-1);
    expect(last.sessionId).toBe(id);
    expect(last.endReason).toBe('user_initiated');
    expect(last.finalized).toBe(true);
    expect(session.sessionId).toBeNull();
    // Ending twice is a no-op, not a second save or a second notification.
    const savesBefore = finalSaves().length;
    expect(session.endSession('user_initiated')).toBe(false);
    expect(finalSaves()).toHaveLength(savesBefore);
    expect(ended).toHaveLength(1);
  });
});

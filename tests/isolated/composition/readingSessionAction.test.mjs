/**
 * The `reading-session` learner action — what a preschooler's card DOES at the
 * living-room reader.
 *
 * The decision this file exists for is D2: **a reading session never seizes the
 * TV from whoever is already watching it.** A family movie is on, a four-year-old
 * wanders in and taps their card — the movie keeps playing, the child gets a
 * brief on-screen acknowledgement, and no session opens. Both halves matter:
 * seizing the TV is the loud failure, and doing nothing visible is the quiet one
 * (invariant 5 — a child who taps and sees nothing taps harder).
 *
 * `FOREIGN_PLAY` is a state of its own and not a flavour of `READING`, and this
 * handler is where that distinction is actually made: the question is
 * *did a reading session start this?*, which is exactly "is a session open at
 * this reader?". Collapsing the two is how a family movie gets logged as
 * somebody's homework.
 */
import { describe, it, expect, vi } from 'vitest';
import { ReadingSessionService as ProductionReadingSessionService } from "../../../__app_modules/learning/school/server/application/ReadingSessionService.mjs";
import { EventBusSchoolRealtimeAdapter } from "../../../__app_modules/learning/school/server/adapters/eventbus/EventBusSchoolRealtimeAdapter.mjs";
import { makeReadingSessionHandler, makeReadingTimeoutHandler } from "../../../__app_modules/learning/school/server/composition/learnerCardActions.mjs";

const silent = { warn() {}, info() {}, error() {}, debug() {} };
const TEST_SCHEDULER = { withDeadline: (work) => work, every: () => () => {}, wait: async () => {} };
class ReadingSessionService extends ProductionReadingSessionService {
  constructor(config = {}) { super({ scheduler: TEST_SCHEDULER, ...config }); }
}

function build({
  playing = false,
  wake = async () => ({ ok: true }),
  scheduler = TEST_SCHEDULER,
  logger = silent,
  alertAdult = null,
  ackTimeoutMs = 8_000,
  maxDeliveryAttempts = 3,
  initialDeliveryBudgetMs = undefined,
} = {}) {
  const sent = [];
  // ONE bus, shared by the store and the handler, exactly as composition wires
  // it: `session-open` is the store's own broadcast and `session-refused` is
  // the handler's, and the screen hears both on the same topic.
  const bus = { broadcast: (topic, payload) => sent.push({ topic, payload }) };
  const store = new ReadingSessionService({ realtime: new EventBusSchoolRealtimeAdapter({ eventBus: bus }), logger, scheduler });
  const woke = [];
  const handler = makeReadingSessionHandler({
    sessions: store,
    isPlaying: typeof playing === 'function' ? playing : () => playing,
    wakeScreen: async (args) => { woke.push(args); return wake(args); },
    alertAdult,
    ackTimeoutMs,
    maxDeliveryAttempts,
    ...(initialDeliveryBudgetMs === undefined ? {} : { initialDeliveryBudgetMs }),
    eventBus: bus,
    logger,
  });
  return { handler, sessions: store, sent, woke };
}

const tap = (over = {}) => ({ learnerId: 'user_5', location: 'livingroom', target: 'livingroom-tv', ...over });
const acknowledgeCurrent = (sessions) => {
  const current = sessions.current('livingroom');
  const presentation = current?.pendingPresentation;
  if (presentation) sessions.acknowledge('livingroom', presentation);
  return sessions.current('livingroom');
};

describe('reading-session — an ordinary card tap opens a session', () => {
  it('opens a session for the learner at that reader', async () => {
    const { handler, sessions } = build();
    const result = await handler(tap());
    expect(sessions.current('livingroom')).toMatchObject({ learnerId: 'user_5', state: 'presenting' });
    expect(result).toMatchObject({ status: 'reading_session_presenting', learnerId: 'user_5' });
  });

  it('wakes the reader s screen, naming the target the reader declared', async () => {
    const { handler, woke } = build();
    await handler(tap());
    expect(woke).toEqual([{ target: 'livingroom-tv', location: 'livingroom' }]);
  });

  it('tells the screen who is standing there', async () => {
    const { handler, sent } = build();
    await handler(tap());
    expect(sent.find((entry) => entry.payload?.event === 'session-present')).toMatchObject({
      topic: 'reading:livingroom',
      payload: { event: 'session-present', learnerId: 'user_5', reason: 'initial' },
    });
  });

  it('a second card at a rendered prompt commits only after its new face is acknowledged', async () => {
    const { handler, sessions } = build();
    await handler(tap());
    acknowledgeCurrent(sessions);
    const previous = sessions.current('livingroom');
    const result = await handler(tap({ learnerId: 'user_3' }));
    expect(result.status).toBe('reading_session_presenting');
    expect(sessions.current('livingroom')).toMatchObject({ learnerId: 'user_5', sessionId: previous.sessionId });
    acknowledgeCurrent(sessions);
    expect(sessions.current('livingroom').learnerId).toBe('user_3');
    expect(sessions.current('livingroom').sessionId).not.toBe(previous.sessionId);
  });

  it('the same card at the launch prompt reannounces without rotating the session', async () => {
    const { handler, sessions } = build();
    await handler(tap());
    acknowledgeCurrent(sessions);
    const before = sessions.current('livingroom');

    const result = await handler(tap());

    expect(result).toMatchObject({ status: 'reading_session_open', sessionId: before.sessionId });
    expect(sessions.current('livingroom')).toEqual(before);
  });

  // §9: a card tap must always answer. A TV that will not wake is worth saying
  // out loud, and is NOT worth refusing the session over — the child is still
  // standing there and the screen may well be on already.
  it('still opens the session when the TV refuses to wake, and says so', async () => {
    const { handler, sessions } = build({ wake: async () => { throw new Error('tv unreachable'); } });
    const result = await handler(tap());
    expect(sessions.current('livingroom')).not.toBeNull();
    expect(result).toMatchObject({ status: 'reading_session_presenting', woke: false });
  });

  it('never rejects, whatever the wake does', async () => {
    for (const wake of [async () => { throw new Error('boom'); }, async () => ({ ok: false })]) {
      const { handler } = build({ wake });
      await expect(handler(tap())).resolves.toMatchObject({ status: 'reading_session_presenting' });
    }
  });

  it('with no wakeScreen wired at all it still opens the session', async () => {
    const sessions = new ReadingSessionService({ logger: silent });
    const handler = makeReadingSessionHandler({ sessions, logger: silent });
    await expect(handler(tap())).resolves.toMatchObject({ status: 'reading_session_presenting' });
    expect(sessions.current('livingroom')).not.toBeNull();
  });

  it('refuses a tap with no reader location rather than opening a session nowhere', async () => {
    const { handler, sessions } = build();
    const result = await handler(tap({ location: null }));
    expect(result).toMatchObject({ status: 'reading_session_failed' });
    expect(sessions.list()).toEqual([]);
  });

  it('replays the exact intent and re-foregrounds after an acknowledgement timeout', async () => {
    const deadlines = [];
    const scheduler = {
      withDeadline: (work) => Promise.race([
        work,
        new Promise((_, reject) => deadlines.push(() => reject(new Error('deadline')))),
      ]),
      every: () => () => {},
      wait: async () => {},
    };
    const logger = { ...silent, info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const r = build({ scheduler, logger });

    await r.handler(tap());
    expect(deadlines).toHaveLength(1);

    deadlines.shift()();
    await vi.waitFor(() => expect(r.woke).toHaveLength(2));
    const active = r.sessions.current('livingroom');
    r.sessions.acknowledge('livingroom', active.sessionId);

    await vi.waitFor(() => expect(logger.info).toHaveBeenCalledWith(
      'school.reading.delivery-acknowledged',
      expect.objectContaining({ sessionId: active.sessionId, attempt: 2 }),
    ));
    expect(r.woke[1]).toMatchObject({ target: 'livingroom-tv', location: 'livingroom', prepareOnly: true });
    expect(r.sent.filter((entry) => entry.payload?.event === 'session-present')).toHaveLength(2);
    expect(r.sent.filter((entry) => entry.payload?.event === 'session-open')).toHaveLength(1);
  });

  it('alerts an adult only after every bounded delivery recovery attempt fails', async () => {
    const scheduler = {
      withDeadline: async () => { throw new Error('deadline'); },
      every: () => () => {},
      wait: async () => {},
    };
    const alertAdult = vi.fn(async () => {});
    const logger = { ...silent, info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const r = build({ scheduler, logger, alertAdult, maxDeliveryAttempts: 3, initialDeliveryBudgetMs: 0 });

    await r.handler(tap());

    await vi.waitFor(() => expect(alertAdult).toHaveBeenCalledTimes(1));
    expect(r.woke).toEqual([
      { target: 'livingroom-tv', location: 'livingroom' },
      { target: 'livingroom-tv', location: 'livingroom', prepareOnly: true },
      { target: 'livingroom-tv', location: 'livingroom', prepareOnly: true },
    ]);
    expect(logger.error).toHaveBeenCalledWith(
      'school.reading.delivery-unacknowledged',
      expect.objectContaining({ attempts: 3 }),
    );
  });
});

describe('reading-session timeout composition', () => {
  it('uses the configured end_location for tv-off', async () => {
    const turns = [];
    const timeout = makeReadingTimeoutHandler({
      locations: () => ({ livingroom: { end: 'tv-off', end_location: 'living_room' } }),
      tv: { turnOff: async (location) => turns.push(location) }, logger: silent,
    });
    await expect(timeout({ location: 'livingroom' })).resolves.toEqual({ action: 'tv-off', location: 'living_room' });
    expect(turns).toEqual(['living_room']);
  });

  it('leaves the TV alone so a non-tv-off source returns to its idle/art surface', async () => {
    const turnOff = () => { throw new Error('must not power off'); };
    const timeout = makeReadingTimeoutHandler({ locations: () => ({ livingroom: {} }), tv: { turnOff }, logger: silent });
    await expect(timeout({ location: 'livingroom' })).resolves.toEqual({ action: 'idle' });
  });
});

describe('reading-session — a card tapped while unrelated content plays (D2)', () => {
  it('does NOT open a session', async () => {
    const { handler, sessions } = build({ playing: true });
    await handler(tap());
    expect(sessions.current('livingroom')).toBeNull();
  });

  it('does NOT touch the TV — the movie keeps playing', async () => {
    const { handler, woke } = build({ playing: true });
    await handler(tap());
    expect(woke).toEqual([]);
  });

  it('acknowledges the tap on screen anyway — the refusal is visible, not silent', async () => {
    const { handler, sent } = build({ playing: true });
    await handler(tap());
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      topic: 'reading:livingroom',
      payload: { event: 'session-refused', reason: 'content-playing', learnerId: 'user_5' },
    });
  });

  it('reports the refusal by name rather than pretending it opened', async () => {
    const { handler } = build({ playing: true });
    expect(await handler(tap())).toMatchObject({
      status: 'reading_session_refused', reason: 'content-playing', learnerId: 'user_5',
    });
  });

  it('asks about the READER S OWN target, not some other room s TV', async () => {
    const asked = [];
    const { handler } = build({ playing: (id) => { asked.push(id); return false; } });
    await handler(tap());
    expect(asked).toEqual(['livingroom-tv']);
  });

  /**
   * A story the session started is not foreign play, but it is still an
   * occupied Story Time session. Learner hand-off is forbidden until the
   * launch card has visibly returned.
   */
  it('refuses learner-b\'s card during learner-a\'s Three Little Pigs story without changing learner-a\'s session', async () => {
    const { handler, sessions } = build({ playing: true });
    sessions.open({ location: 'livingroom', learnerId: 'learner-a' });
    sessions.update('livingroom', {
      state: 'reading',
      pick: { learnerId: 'learner-a', pickId: 'pick_mtku4ebd_2', contentId: 'plex:620707' },
      playing: { learnerId: 'learner-a', pickId: 'pick_mtku4ebd_2' },
    });
    const before = sessions.current('livingroom');

    const result = await handler(tap({ learnerId: 'learner-b' }));

    expect(result).toMatchObject({ status: 'reading_session_refused', reason: 'not-at-launch-card' });
    expect(sessions.current('livingroom')).toEqual(before);
  });

  it('the refusal leaves playback attribution and the session id untouched', async () => {
    const { handler, sessions } = build({ playing: true });
    sessions.open({ location: 'livingroom', learnerId: 'user_5' });
    sessions.update('livingroom', { state: 'reading', playing: { learnerId: 'user_5', pickId: 'pick_1' } });
    const before = sessions.current('livingroom');

    await handler(tap({ learnerId: 'user_3' }));

    const now = sessions.current('livingroom');
    expect(now).toEqual(before);
    expect(now).toMatchObject({
      learnerId: 'user_5', sessionId: before.sessionId, state: 'reading',
      playing: { learnerId: 'user_5', pickId: 'pick_1' },
    });
  });

  it.each(['starting', 'presenting', 'confirm', 'reading', 'celebrating', 'returning'])(
    'refuses every learner card in %s and preserves the exact session object',
    async (state) => {
      const { handler, sessions } = build({ playing: true });
      sessions.open({ location: 'livingroom', learnerId: 'user_5', state });
      if (state === 'confirm' || state === 'reading') {
        sessions.update('livingroom', {
          state,
          pick: { learnerId: 'user_5', pickId: 'pick_1', contentId: 'plex:620707' },
          ...(state === 'reading' ? { playing: { learnerId: 'user_5', pickId: 'pick_1' } } : {}),
        });
      }
      const before = sessions.current('livingroom');

      const result = await handler(tap({ learnerId: state === 'reading' ? 'user_5' : 'user_3' }));

      expect(result).toMatchObject({ status: 'reading_session_refused', reason: 'not-at-launch-card' });
      expect(sessions.current('livingroom')).toBe(before);
    },
  );

  it('with no isPlaying source wired, a tap opens a session rather than being refused on a guess', async () => {
    const sessions = new ReadingSessionService({ logger: silent });
    const handler = makeReadingSessionHandler({ sessions, logger: silent });
    await expect(handler(tap())).resolves.toMatchObject({ status: 'reading_session_presenting' });
  });

  it('a THROWING isPlaying opens the session too — it must not become a refusal', async () => {
    const { handler, sessions } = build({ playing: () => { throw new Error('tracker down'); } });
    await expect(handler(tap())).resolves.toMatchObject({ status: 'reading_session_presenting' });
    expect(sessions.current('livingroom')).not.toBeNull();
  });

  it('a dead bus cannot turn a refusal into a crash, or into a seized TV', async () => {
    const sessions = new ReadingSessionService({ logger: silent });
    const handler = makeReadingSessionHandler({
      sessions,
      isPlaying: () => true,
      eventBus: { broadcast() { throw new Error('bus is gone'); } },
      logger: silent,
    });
    await expect(handler(tap())).resolves.toMatchObject({ status: 'reading_session_refused' });
    expect(sessions.current('livingroom')).toBeNull();
  });

  it('a throwing logger cannot break the tap either', async () => {
    const sessions = new ReadingSessionService({ logger: silent });
    const handler = makeReadingSessionHandler({
      sessions,
      isPlaying: () => true,
      eventBus: { broadcast() {} },
      logger: { info() { throw new Error('log transport down'); }, warn() { throw new Error('log transport down'); } },
    });
    await expect(handler(tap())).resolves.toMatchObject({ status: 'reading_session_refused' });
  });
});

describe('reading-session — a cold TV gets long enough to paint (2026-09-30)', () => {
  // On 2026-09-30 the page loaded 11s after the wake returned and received the
  // launch card 0.5s before a 2 x 8s budget closed the session. The budget is
  // now time-shaped: ~60s of replays, re-foregrounding only as often as before.
  const failingScheduler = () => ({
    withDeadline: async () => { throw new Error('deadline'); },
    every: () => () => {},
    wait: async () => {},
  });

  it('keeps replaying for the whole budget before giving up — 8 attempts at the defaults', async () => {
    const logger = { ...silent, info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const alertAdult = vi.fn(async () => {});
    const r = build({ scheduler: failingScheduler(), logger, alertAdult, maxDeliveryAttempts: 2 });

    await r.handler(tap());

    await vi.waitFor(() => expect(alertAdult).toHaveBeenCalledTimes(1));
    expect(logger.error).toHaveBeenCalledWith(
      'school.reading.delivery-unacknowledged',
      expect.objectContaining({ attempts: 8, budgetMs: 60_000 }),
    );
    // One initial wake, then re-foreground only once (maxDeliveryAttempts - 1):
    // a cold Shield is not helped by being foregrounded every eight seconds.
    expect(r.woke).toEqual([
      { target: 'livingroom-tv', location: 'livingroom' },
      { target: 'livingroom-tv', location: 'livingroom', prepareOnly: true },
    ]);
    const presents = r.sent.filter((e) => e.payload?.event === 'session-present');
    expect(presents).toHaveLength(8); // activate + 7 replays
    expect(r.sessions.current('livingroom')).toBeNull();
  });

  it('an ACK that lands on the third attempt commits the prompt and nothing is closed', async () => {
    let calls = 0;
    let store = null;
    const scheduler = {
      withDeadline: async (work) => {
        calls += 1;
        if (calls === 3) {
          const pending = store.current('livingroom')?.pendingPresentation;
          if (pending) store.acknowledge('livingroom', pending);
          return work;
        }
        throw new Error('deadline');
      },
      every: () => () => {},
      wait: async () => {},
    };
    const alertAdult = vi.fn(async () => {});
    const r = build({ scheduler, alertAdult, maxDeliveryAttempts: 2 });
    store = r.sessions;

    await r.handler(tap());

    await vi.waitFor(() => expect(r.sessions.current('livingroom')?.state).toBe('prompt'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(alertAdult).not.toHaveBeenCalled();
    expect(r.sent.some((e) => e.payload?.event === 'session-close')).toBe(false);
  });
  // 2026-12-01: the child's book was HELD at +27 s, the Shield was in standby
  // and only came back 16 s after the 60 s budget closed the session — the
  // held book was lost with it. A held book is a child standing at the reader
  // with a book in hand: the budget gets one extension for that, no more.
  const holdingRig = (scheduler, extra = {}) => {
    let store = null;
    const r = build({
      scheduler, maxDeliveryAttempts: 2,
      wake: async () => {
        store.holdBook('livingroom', { pickId: 'pick_held_1', learnerId: 'user_5', contentId: 'plex:621560' });
        return { ok: true };
      },
      ...extra,
    });
    store = r.sessions;
    return r;
  };

  it('a book held when the budget runs out extends delivery once, and a late ACK still plays it', async () => {
    let calls = 0;
    let store = null;
    const scheduler = {
      withDeadline: async (work) => {
        calls += 1;
        if (calls === 10) {
          const pending = store.current('livingroom')?.pendingPresentation;
          if (pending) store.acknowledge('livingroom', pending);
          return work;
        }
        throw new Error('deadline');
      },
      every: () => () => {},
      wait: async () => {},
    };
    const logger = { ...silent, info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const alertAdult = vi.fn(async () => {});
    const r = holdingRig(scheduler, { logger, alertAdult });
    store = r.sessions;

    await r.handler(tap());

    await vi.waitFor(() => expect(r.sessions.current('livingroom')?.state).toBe('confirm'));
    expect(r.sessions.current('livingroom').pick).toMatchObject({ pickId: 'pick_held_1', contentId: 'plex:621560' });
    expect(logger.warn).toHaveBeenCalledWith('school.reading.delivery-extended', expect.objectContaining({
      reason: 'book-held', heldContentId: 'plex:621560', extensionMs: 60_000,
    }));
    expect(alertAdult).not.toHaveBeenCalled();
    expect(r.sent.some((e) => e.payload?.event === 'session-close')).toBe(false);
    // The extension re-foregrounds the reader once: initial wake, the first
    // replay's re-foreground, and the extension's.
    expect(r.woke).toEqual([
      { target: 'livingroom-tv', location: 'livingroom' },
      { target: 'livingroom-tv', location: 'livingroom', prepareOnly: true },
      { target: 'livingroom-tv', location: 'livingroom', prepareOnly: true },
    ]);
  });

  it('the extension is spent once: a held book still closes unseen after budget + extension', async () => {
    const logger = { ...silent, info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const alertAdult = vi.fn(async () => {});
    const r = holdingRig(failingScheduler(), { logger, alertAdult });

    await r.handler(tap());

    await vi.waitFor(() => expect(alertAdult).toHaveBeenCalledTimes(1));
    expect(logger.error).toHaveBeenCalledWith(
      'school.reading.delivery-unacknowledged',
      expect.objectContaining({ attempts: 16, budgetMs: 120_000 }),
    );
    expect(r.sessions.recentlyClosed('livingroom')).toMatchObject({ reason: 'presentation-unacknowledged' });
  });

  it('no held book, no extension — the 60 s budget is unchanged', async () => {
    const logger = { ...silent, info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const r = build({ scheduler: failingScheduler(), logger, alertAdult: vi.fn(async () => {}), maxDeliveryAttempts: 2 });
    await r.handler(tap());
    await vi.waitFor(() => expect(r.sessions.current('livingroom')).toBeNull());
    expect(logger.warn).not.toHaveBeenCalledWith('school.reading.delivery-extended', expect.anything());
  });
});

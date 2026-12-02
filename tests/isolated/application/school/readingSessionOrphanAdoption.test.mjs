/**
 * A book that plays at a reader just after the system closed that reader's
 * session as `presentation-unacknowledged` is ADOPTED for the learner who lost
 * the session — through the same adoption the learner card uses (D12).
 *
 * The field case (2026-12-01, living room): kid1 scanned their card, the Shield
 * was in standby and painted nothing, and the initial launch card's 60 s ACK
 * budget closed the session `presentation-unacknowledged` (book-held at +27 s
 * was lost with it). kid1 re-tapped the book 16 s after the close. With no
 * session open the tap dispatched as ordinary content: the Shield woke, the
 * story played start to finish — nine minutes — and nothing was credited,
 * because adoption only ever ran off a SECOND card scan, which never came.
 *
 * The server's half is pinned here: the unclaimed book is offered for adoption
 * to the departed learner, with a playback wait long enough for a cold screen
 * to load and start the story. The TV still proves it (resolveAdoptablePlayback).
 */
import { describe, it, expect } from 'vitest';
import {
  ReadingSessionService as ProductionReadingSessionService,
  DEFAULT_IDLE_TIMEOUT_MS,
} from "../../../../__app_modules/learning/school/server/application/ReadingSessionService.mjs";
import {
  ReadingSessionInterceptor,
  ORPHAN_AWAIT_PLAYBACK_MS,
} from "../../../../__app_modules/learning/school/server/application/readingSessionInterceptor.mjs";

const silent = { warn() {}, info() {}, error() {}, debug() {} };
const PASS_THROUGH = { withDeadline: (work) => work, every: () => () => {}, wait: async () => {} };
const ALWAYS_LATE = { withDeadline: async () => { throw new Error('deadline'); }, every: () => () => {}, wait: async () => {} };

const BOOK = 'plex:621560';

function rig({ scheduler = PASS_THROUGH, repeatCheck = async () => ({ refuse: false }) } = {}) {
  const state = { now: Date.parse('2026-12-02T03:55:31Z') };
  const clock = () => new Date(state.now);
  const sent = [];
  const lines = [];
  const logger = {
    info: (event, data) => lines.push({ level: 'info', event, data }),
    warn: (event, data) => lines.push({ level: 'warn', event, data }),
    error: (event, data) => lines.push({ level: 'error', event, data }),
    debug() {},
  };
  const realtime = {
    readingRoomChanged: (location, { kind, ...payload }) => sent.push({ event: kind, location, ...payload }),
  };
  const sessions = new ProductionReadingSessionService({ realtime, logger: silent, clock, scheduler });
  const storyTime = {
    status: async () => ({ error: false, enrolled: true, count: 0, target: 1, doneToday: false }),
    repeatCheck,
    studyDay: () => '2026-12-01',
  };
  const interceptor = new ReadingSessionInterceptor({ sessions, storyTime, realtime, clock, logger });
  return {
    sessions, interceptor, sent, lines,
    tick: (ms) => { state.now += ms; },
    departs: (reason, learnerId = 'kid1', { held = null } = {}) => {
      sessions.open({ location: 'livingroom', learnerId, target: 'livingroom-tv', state: held ? 'starting' : undefined });
      if (held) sessions.holdBook('livingroom', { pickId: 'pick_held_1', learnerId, contentId: held });
      sessions.close('livingroom', { reason });
    },
    tapBook: (contentId = BOOK) => interceptor.claim({
      kind: 'content', dispatchId: 'd1', target: 'livingroom-tv', location: 'livingroom',
      expression: { action: 'play-next', contentId, options: {} }, posture: 'authoritative',
    }),
    logged: (event) => lines.filter((l) => l.event === event),
  };
}

/** Let the fire-and-forget adoption run without leaning on a timer. */
const settle = async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); };

describe('a book that plays just after a presentation timeout (2026-12-01)', () => {
  it('the field case: the book still dispatches, and is offered for adoption to the departed learner', async () => {
    const r = rig();
    r.departs('presentation-unacknowledged');
    r.tick(16_000);

    const claim = await r.tapBook();
    await settle();

    // The story is not held back: it dispatches exactly as before, which is
    // what wakes a cold TV and starts it.
    expect(claim).toBeNull();
    const session = r.sessions.current('livingroom');
    expect(session).toMatchObject({ learnerId: 'kid1', state: 'presenting' });
    expect(session.pendingPresentation).toMatchObject({
      reason: 'adopt',
      adopt: { contentId: BOOK, studyDay: '2026-12-01', awaitPlaybackMs: ORPHAN_AWAIT_PLAYBACK_MS },
    });
    expect(r.sent.find((m) => m.event === 'session-present')).toMatchObject({ reason: 'adopt', learnerId: 'kid1' });
    expect(r.logged('school.reading.orphan-adoption-offered')[0]?.data).toMatchObject({
      location: 'livingroom', learnerId: 'kid1', contentId: BOOK,
      closeReason: 'presentation-unacknowledged', sinceCloseMs: 16_000,
    });
  });

  it('the TV s ACK commits the adopted, server-minted pick for the departed learner', async () => {
    const r = rig();
    r.departs('presentation-unacknowledged');
    r.tick(16_000);
    await r.tapBook();
    await settle();
    const pending = r.sessions.current('livingroom').pendingPresentation;
    r.sessions.acknowledge('livingroom', pending);
    expect(r.sessions.current('livingroom')).toMatchObject({
      state: 'confirm',
      pick: { pickId: pending.adopt.pickId, learnerId: 'kid1', contentId: BOOK, adopted: true },
    });
  });

  it('waits long enough for a cold screen: the ACK loop covers the playback wait plus one replay', async () => {
    const r = rig({ scheduler: ALWAYS_LATE });
    r.departs('presentation-unacknowledged');
    r.tick(16_000);
    await r.tapBook();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await settle();
    const gaveUp = r.logged('school.reading.adoption-unacknowledged')[0];
    expect(gaveUp?.data).toMatchObject({ origin: 'orphan', attempts: Math.ceil((ORPHAN_AWAIT_PLAYBACK_MS + 8_000) / 8_000) });
    // Abandoning gives the room back exactly as the presentation timeout left
    // it, so the child's card is still let in by the own-room exemption.
    expect(r.sessions.current('livingroom')).toBeNull();
    expect(r.sessions.recentlyDeparted('livingroom')).toMatchObject({ reason: 'presentation-unacknowledged', session: { learnerId: 'kid1' } });
  });

  it('is not offered after a day-done close — the child handed the room back', async () => {
    const r = rig();
    r.departs('day-done');
    r.tick(5_000);
    await r.tapBook();
    await settle();
    expect(r.sessions.current('livingroom')).toBeNull();
    expect(r.logged('school.reading.orphan-adoption-skipped')[0]?.data).toMatchObject({ reason: 'close-not-adoptable', closeReason: 'day-done' });
  });

  it('is not offered after an idle timeout past the reopen grace — that is a room nobody was using', async () => {
    const r = rig();
    r.departs('timeout');
    r.tick(60_000);
    await r.tapBook();
    await settle();
    expect(r.sessions.current('livingroom')).toBeNull();
    expect(r.logged('school.reading.orphan-adoption-skipped')[0]?.data).toMatchObject({ closeReason: 'timeout' });
  });

  it('is not offered once the departure window has passed', async () => {
    const r = rig();
    r.departs('presentation-unacknowledged');
    r.tick(DEFAULT_IDLE_TIMEOUT_MS + 1);
    await r.tapBook();
    await settle();
    expect(r.sessions.current('livingroom')).toBeNull();
    expect(r.logged('school.reading.orphan-adoption-offered')).toHaveLength(0);
  });

  it('is not offered for a book the learner read recently — an adopted story is credited', async () => {
    const r = rig({ repeatCheck: async () => ({ refuse: true, lastReadOn: '2026-11-30', today: '2026-12-01', noRepeatDays: 4 }) });
    r.departs('presentation-unacknowledged');
    r.tick(16_000);
    await r.tapBook();
    await settle();
    expect(r.sessions.current('livingroom')).toBeNull();
    expect(r.logged('school.reading.orphan-adoption-skipped')[0]?.data).toMatchObject({ reason: 'read-recently', learnerId: 'kid1' });
  });

  it('a pending orphan adoption never suppresses the dispatched book s own end: tv-off', async () => {
    const r = rig();
    r.departs('presentation-unacknowledged');
    r.tick(16_000);
    const book = {
      kind: 'content', dispatchId: 'd1', target: 'livingroom-tv', location: 'livingroom',
      expression: { action: 'play-next', contentId: BOOK, options: {} }, posture: 'authoritative',
    };
    await r.interceptor.claim(book);
    await settle();
    expect(r.sessions.current('livingroom')?.pendingPresentation?.reason).toBe('adopt');
    // If the TV declines, this story ends unclaimed — and must still turn the room off.
    expect(r.interceptor.suppressEnd(book)).toBe(false);
  });

  it('the held book itself is adopted for the whole departure window — the field case held it at +27 s', async () => {
    const r = rig();
    r.departs('presentation-unacknowledged', 'kid1', { held: BOOK });
    r.tick(100_000);
    await r.tapBook(BOOK);
    await settle();
    expect(r.sessions.current('livingroom')?.pendingPresentation).toMatchObject({ reason: 'adopt', learnerId: 'kid1', adopt: { contentId: BOOK } });
  });

  it('when a book was held, a DIFFERENT book is not adopted — it may be someone else s', async () => {
    const r = rig();
    r.departs('presentation-unacknowledged', 'kid1', { held: BOOK });
    r.tick(16_000);
    await r.tapBook('plex:999001');
    await settle();
    expect(r.sessions.current('livingroom')).toBeNull();
    expect(r.logged('school.reading.orphan-adoption-skipped')[0]?.data).toMatchObject({ reason: 'different-book', heldContentId: BOOK });
  });

  it('with no held book, only the 45 s reopen grace adopts', async () => {
    const r = rig();
    r.departs('presentation-unacknowledged');
    r.tick(60_000);
    await r.tapBook();
    await settle();
    expect(r.sessions.current('livingroom')).toBeNull();
    expect(r.logged('school.reading.orphan-adoption-skipped')[0]?.data).toMatchObject({ reason: 'outside-grace' });
  });

  it('the unclaimed record is still noted, so a card can adopt the story if this offer fails', async () => {
    const r = rig();
    r.departs('presentation-unacknowledged');
    r.tick(16_000);
    await r.tapBook();
    expect(r.sessions.unclaimedPlay('livingroom')).toMatchObject({ contentId: BOOK });
  });
});

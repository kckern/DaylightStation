import { omrFrameError } from "../../domain/omrFrame.mjs";
import { ISchoolRealtimeGateway } from "../../application/ports/ISchoolRealtimeGateway.mjs";

const DEFAULT_PRINT_TOPIC = 'omr';

function printTopics(config = {}) {
  const readers = config?.scanners || {};
  return [...new Set([DEFAULT_PRINT_TOPIC, ...Object.values(readers).map((entry) => entry?.topic).filter(Boolean)])];
}

function decodePrintSheet(marks) {
  const error = omrFrameError(marks);
  if (error) return { testId: null, answers: {}, error };
  const columns = Array.isArray(marks) ? marks : [];
  const candidates = [];
  let anyDigit = false;
  let testId = '';
  for (let index = 0; index < 7; index += 1) {
    const digits = [];
    const mask = columns[index] | 0;
    for (let digit = 0; digit <= 9; digit += 1) if (mask & (1 << (9 - digit))) digits.push(digit);
    candidates.push(digits);
    if (digits.length === 1) { testId += String(digits[0]); anyDigit = true; }
    else { testId += '?'; if (digits.length > 1) anyDigit = true; }
  }
  const answers = {};
  const letters = ['A', 'B', 'C', 'D', 'E'];
  const read = (mask, topBit, question) => {
    const selected = letters.filter((_, offset) => mask & (1 << (topBit - offset)));
    if (selected.length === 1) answers[question] = selected[0];
    else if (selected.length > 1) answers[question] = selected;
  };
  for (let index = 0; index < 25; index += 1) {
    const mask = columns[index + 7];
    if (!mask) continue;
    read(mask, 10, index + 1);
    read(mask, 4, index + 26);
  }
  const decoded = { testId: anyDigit ? testId : null, answers };
  if (decoded.testId?.includes('?')) decoded.testIdCandidates = candidates;
  return decoded;
}

/** Anti-corruption adapter between School facts and the shared event bus. */
export class EventBusSchoolRealtimeAdapter extends ISchoolRealtimeGateway {
  #bus;
  constructor({ eventBus } = {}) {
    super();
    if (!eventBus) throw new Error('EventBusSchoolRealtimeAdapter requires eventBus');
    this.#bus = eventBus;
  }

  #on(topic, handler, map = (value) => value) {
    return this.#bus.subscribe(topic, (wire) => {
      const fact = map(wire);
      return fact == null ? undefined : handler(fact);
    });
  }
  #publish(topic, payload) { return (this.#bus.publish ?? this.#bus.broadcast)?.call(this.#bus, topic, payload); }
  #broadcast(topic, payload) { return (this.#bus.broadcast ?? this.#bus.publish)?.call(this.#bus, topic, payload); }

  bookScanAvailable({ screenId, intentId }) {
    return this.#broadcast('school', { type: 'school.book-scan', screenId, intentId });
  }

  onLanguageDayCompleted(handler) { return this.#on('school.language.day-complete', handler); }
  onApprovedLaunchDispatched(handler) {
    return this.#on('donow', handler, (wire) => wire?.type === 'donow.dispatched'
      && wire.approved === true && wire.requestedBy === 'school-scan' ? {
        sessionId: wire.ref, surface: wire.surface, approvalId: wire.approvalId ?? null,
      } : null);
  }
  onFitnessActivityAccepted(handler) { return this.#on('fitness.school-attempt.accepted', handler); }
  onFitnessActivityAssessed(handler) { return this.#on('fitness.school-attempt.assessed', handler); }
  onPianoLessonCompleted(handler) { return this.#on('piano.lesson.completed', handler); }
  onPianoChallengeCompleted(handler) { return this.#on('piano.school-challenge.completed', handler); }
  onSessionOutcomeRecorded(handler) { return this.#on('school.session.outcome-recorded', handler); }
  onCompletionInputChanged(handler) {
    const learner = (wire) => {
      const learnerId = wire?.learnerId ?? wire?.userId;
      return typeof learnerId === 'string' && learnerId.trim()
        ? { ...wire, learnerId: learnerId.trim() }
        : null;
    };
    const schoolChange = (wire) => ['story-read', 'printed-activity-complete', 'media-lesson-complete', 'book-log-changed', 'record-changed', 'program-day-bypass-changed'].includes(wire?.event)
      ? learner(wire) : null;
    const unsubscribers = [
      this.#on('school.session.outcome-recorded', handler, learner),
      this.#on('school.card-ladder.day-complete', handler, learner),
      this.#on('piano.lesson.completed', handler, learner),
      this.#on('piano.school-challenge.completed', handler, learner),
      this.#on('school.assignments.changed', handler, learner),
      this.#on('school', handler, schoolChange),
    ];
    return () => unsubscribers.forEach((unsubscribe) => unsubscribe?.());
  }
  onCompletionStateObserved(handler) { return this.#on('school.completion.state-observed', handler); }
  /**
   * Every fact that can change what a learner's day reads like — the status
   * board's own refresh triggers plus every completion input — as
   * `{learnerId}`, or `{learnerId: null}` meaning the whole household. Feeds
   * the day-read index (`SchoolDayReadIndex`), so it errs wide: a fact about a
   * learner that names nobody reads as household-wide. Internal subscribers
   * run before the WebSocket broadcast, so a board re-reading on the same
   * event always finds the learner's answers already dropped.
   */
  onDayReadInputChanged(handler) {
    const learnersOf = (wire) => {
      const ids = [wire?.learnerId, wire?.userId, ...(Array.isArray(wire?.learnerIds) ? wire.learnerIds : [])]
        .filter((id) => typeof id === 'string' && id.trim()).map((id) => id.trim());
      return [...new Set(ids)];
    };
    const emit = (ids) => {
      if (!ids.length) return handler({ learnerId: null });
      ids.forEach((learnerId) => handler({ learnerId }));
      return undefined;
    };
    // A learner's own evidence: one learner, or everyone when it names none.
    const evidence = (wire) => emit(learnersOf(wire));
    const evidenceTopics = [
      'school.session.outcome-recorded', 'school.card-ladder.day-complete', 'school.language.day-complete',
      'piano.lesson.completed', 'piano.school-challenge.completed', 'school.assignments.changed',
      'fitness.school-attempt.accepted', 'fitness.school-attempt.assessed',
    ];
    const unsubscribers = evidenceTopics.map((topic) => this.#bus.subscribe(topic, evidence));
    // Coins move only the printed economy line, so only answers that carry it
    // (`scope: 'economy'`) are dropped. The Portal's `school` coins-changed
    // relay of the same fact is skipped below for that reason.
    unsubscribers.push(this.#bus.subscribe('economy.coins-changed', (wire) => {
      learnersOf(wire).forEach((learnerId) => handler({ learnerId, scope: 'economy' }));
    }));
    // The board's `school` events all name their learner; the one that names
    // nobody on purpose is a household-wide record change (calendar, pass mark).
    unsubscribers.push(this.#bus.subscribe('school', (wire) => {
      if (wire?.event === 'coins-changed') return undefined;
      const ids = learnersOf(wire);
      if (ids.length) return emit(ids);
      if (wire?.event === 'record-changed') return emit([]);
      return undefined;
    }));
    // A scan's outcome (the board re-reads on every `scan-*`).
    unsubscribers.push(this.#bus.subscribe(DEFAULT_PRINT_TOPIC, (wire) => (
      typeof wire?.event === 'string' && wire.event.startsWith('scan-') ? evidence(wire) : undefined
    )));
    // A learner's day turned complete or reopened.
    unsubscribers.push(this.#bus.subscribe('state-gates', (wire) => {
      const payload = wire?.payload ?? {};
      const gateId = payload.current?.gateId ?? payload.gateId ?? null;
      if (gateId !== 'school.day-complete') return undefined;
      const learnerId = payload.current?.subject?.id ?? payload.subject?.id ?? null;
      return emit(typeof learnerId === 'string' && learnerId ? [learnerId] : []);
    }));
    return () => unsubscribers.forEach((unsubscribe) => unsubscribe?.());
  }
  /**
   * The economy's `economy.coins-changed {userId}`, as a School fact. The
   * topic is a string on the bus: School imports nothing from the economy.
   */
  onCoinsChanged(handler) {
    return this.#on('economy.coins-changed', handler, (wire) => (
      typeof wire?.userId === 'string' && wire.userId.trim() ? { learnerId: wire.userId.trim() } : null
    ));
  }
  onPrintSheet(config, handler) {
    const unsubscribers = printTopics(config).map((topic) => this.#on(topic, handler, (wire) => (
      wire?.event === 'sheet' && Array.isArray(wire.marks) ? { ...decodePrintSheet(wire.marks), device: topic } : null
    )));
    return () => unsubscribers.forEach((unsubscribe) => unsubscribe?.());
  }

  languageDayCompleted(fact) { return this.#publish('school.language.day-complete', fact); }
  cardPracticeDayCompleted(fact) { return this.#publish('school.card-ladder.day-complete', fact); }
  /**
   * `result` (passed | needs_remediation) rides along when the settle knows it,
   * so the Portal board can turn that disc at once; display only, the board's
   * re-read is the answer that stays. A grade correction sends none.
   */
  #assessmentChanged({ learnerId, unitId, sessionId, result = null, studyDay = null }) {
    if (unitId) {
      return this.#broadcast('school', {
        event: 'assessment-changed', learnerId, unitId, sessionId,
        ...(typeof result === 'string' && result ? { result } : {}),
        ...(studyDay ? { studyDay } : {}),
      });
    }
  }
  sessionOutcomeRecorded(fact) {
    const published = this.#publish('school.session.outcome-recorded', fact);
    this.#assessmentChanged(fact);
    return published;
  }
  sessionIssued({ learnerId, sessionId, unitId, type }) {
    return this.#broadcast('school', { event: 'session-issued', learnerId, sessionId, unitId, type });
  }
  sessionGradeChanged({ learnerId, sessionId, unitId, studyDay = null }) {
    this.#assessmentChanged({ learnerId, unitId, sessionId });
    // The session's study day rides along so a payout re-prices that week.
    this.#publish('school.session.outcome-recorded', { learnerId, sessionId, ...(studyDay ? { studyDay } : {}) });
    return this.#broadcast('school', { event: 'session-grade-changed', learnerId, sessionId });
  }
  assignmentsChanged(fact) {
    const published = this.#publish('school.assignments.changed', fact);
    if (fact?.learnerId) this.recordChanged({ learnerIds: [fact.learnerId], kind: 'assignments' });
    return published;
  }
  /**
   * A change to a learner's day with no moment for the child in it (a teacher
   * correction, a plan edit, an excused day): the tablet re-reads that
   * learner and the day is re-checked. One broadcast per learner named; none
   * named means the whole household (a calendar or pass-mark edit).
   */
  recordChanged({ learnerIds = [], kind, studyDay = null } = {}) {
    const ids = [...new Set((learnerIds ?? []).filter((id) => typeof id === 'string' && id.trim()))];
    const day = studyDay ? { studyDay } : {};
    if (!ids.length) return this.#broadcast('school', { event: 'record-changed', learnerId: null, kind, ...day });
    for (const learnerId of ids) this.#broadcast('school', { event: 'record-changed', learnerId, kind, ...day });
    return undefined;
  }
  completionStateObserved(fact) { return this.#publish('school.completion.state-observed', fact); }
  schoolCeremony(announcement) { return this.#broadcast('school', { event: 'piano-lesson-complete', ...announcement }); }
  programDayBypassChanged(announcement) { return this.#broadcast('school', { event: 'program-day-bypass-changed', ...announcement }); }
  /** The Portal's bank strip re-reads that learner's bank on this. */
  coinsChanged({ learnerId }) { return this.#broadcast('school', { event: 'coins-changed', learnerId }); }
  /**
   * Forward every coins-changed fact to the `school` topic, one for one. The
   * Portal coalesces a burst (a payout run mints line by line); this does not.
   * Returns the unsubscribe.
   */
  relayCoinsChanged() { return this.onCoinsChanged((fact) => this.coinsChanged(fact)); }
  storyReadRecorded(announcement) { return this.#broadcast('school', { event: 'story-read', ...announcement }); }
  printedActivityScanned(announcement) { return this.#broadcast('school', { event: 'printed-activity-complete', ...announcement }); }
  workCompleted(announcement) { return this.#broadcast('school', { event: 'work-complete', ...announcement }); }
  mediaLessonCompleted(announcement) { return this.#broadcast('school', { event: 'media-lesson-complete', ...announcement }); }
  readingRoomChanged(location, { kind, ...announcement }) { return this.#broadcast(`reading:${location}`, { event: kind, ...announcement }); }
  printAgendaReady(announcement) { return this.#broadcast('omr', { event: 'agenda-suppressed', ...announcement }); }
  cardPrinted(announcement) { return this.#broadcast('omr', { event: 'card-printed', ...announcement }); }
  printScanResolved({ kind, ...announcement }) { return this.#broadcast(DEFAULT_PRINT_TOPIC, { event: kind, ...announcement }); }
}

export default EventBusSchoolRealtimeAdapter;

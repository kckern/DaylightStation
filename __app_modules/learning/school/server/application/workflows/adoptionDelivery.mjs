/**
 * The ACK loop for an ADOPTION presentation — one loop, two doors.
 *
 * An adoption (`ReadingSessionService#beginAdoption`) is asked of the screen,
 * and the screen proves the running story before it ACKs. Two things ask:
 *
 *   - `card`   — a learner card scanned while their unclaimed book plays (D12,
 *                `makeReadingSessionHandler`);
 *   - `orphan` — a book that dispatched unclaimed just after the system closed
 *                that learner's session `presentation-unacknowledged`
 *                (`ReadingSessionInterceptor`, 2026-12-01).
 *
 * Both wait for the same proof and give up the same way, so they share this.
 * The only difference is how many replays the screen gets: an orphan is offered
 * before its story has started, so it waits through the load.
 *
 * Layer: APPLICATION. Never throws; every outcome is a log line.
 *
 * @param {object} args
 * @param {object} args.sessions - the ReadingSessionService
 * @param {string} args.location
 * @param {string} args.learnerId
 * @param {object} args.session - the presenting session `beginAdoption` returned
 * @param {number} args.attempts - ACK waits before giving up (each `ackTimeoutMs`)
 * @param {number} args.ackTimeoutMs
 * @param {'card'|'orphan'} args.origin - which door asked, on every log line
 * @param {(level: string, event: string, data: object) => void} args.log
 * @returns {Promise<'acknowledged'|'answered'|'abandoned'>}
 */
export async function deliverAdoption({ sessions, location, learnerId, session, attempts, ackTimeoutMs, origin, log }) {
  const presentation = session.pendingPresentation;
  const stillPending = () => sessions.current(location)?.pendingPresentation?.presentationId
    === presentation.presentationId;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    if (await sessions.waitForAcknowledgement(presentation.presentationId, ackTimeoutMs)) {
      log('info', 'school.reading.adoption-acknowledged', {
        location, sessionId: session.sessionId, presentationId: presentation.presentationId, attempt, origin,
      });
      return 'acknowledged';
    }
    // Declined (or otherwise closed) while we waited: the TV has answered, and
    // replaying into a closed room would only end in an error line for an
    // adoption that was refused correctly.
    if (!stillPending()) return 'answered';
    if (attempt < attempts) sessions.reannounce(location, presentation.presentationId);
  }
  // The story keeps playing either way — nothing on the TV was touched until
  // the ACK. Abandoning frees the reader and gives back whatever departure it
  // displaced; the unclaimed record is kept, so the child's next tap tries again.
  if (!stillPending()) return 'answered';
  sessions.abandonAdoption?.(location, presentation.presentationId, { reason: 'adopt-unacknowledged' });
  log('error', 'school.reading.adoption-unacknowledged', {
    location, learnerId, sessionId: session.sessionId,
    presentationId: presentation.presentationId, attempts, origin,
  });
  return 'abandoned';
}

export default deliverAdoption;

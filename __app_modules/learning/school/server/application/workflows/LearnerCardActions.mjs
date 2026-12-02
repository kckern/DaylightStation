/**
 * learnerCardActions — the handlers registered into the trigger pipeline's
 * `learnerActions` registry, one per `learner_action` a reader can declare.
 *
 * Layer: APPLICATION. It coordinates School with the injected trigger
 * pipeline while remaining independent of transport and concrete adapters.
 * The trigger registry knows op names and nothing about School,
 * and this is what keeps it that way. Extracted from an inline arrow in
 * `app.mjs` so it can be tested without booting the app — the contract it holds
 * is worth more than the four lines it saves.
 *
 * @module applications/school/workflows/LearnerCardActions
 */
import { deliverAdoption } from './adoptionDelivery.mjs';

/**
 * The `print-agenda` learner action: School's ResolvePersonalCard, plus the
 * on-screen acknowledgement a cooldown-suppressed tap depends on.
 *
 * THE BROADCAST IS NOT OPTIONAL. A repeat tap inside the print cooldown gets no
 * paper, and this is that tap's ONLY feedback — without it a child who taps and
 * gets nothing just taps harder, which is the exact behaviour the cooldown
 * exists to stop. It rides the `omr` topic because `useScanCeremony.js` already
 * subscribes there; no new transport. It used to be broadcast by
 * `nfcTapIngress`, which is now transport-only and could not know a print had
 * been suppressed.
 *
 * IT IS ALSO BEST-EFFORT, AND THE OUTCOME IS NOT. `responseHandlers.learner`
 * turns a throw into `{ status: 'failed', retryable: true }` — so a broken bus
 * or a broken log transport would report a successful suppression as a failed
 * tap AND release the debounce, printing on the very next tap. Both are
 * swallowed here for that reason.
 *
 * @param {object} deps
 * @param {{execute: Function}} deps.resolvePersonalCard School use case
 * @param {import('../ports/ISchoolRealtimeGateway.mjs').ISchoolRealtimeGateway} [deps.realtime]
 * @param {object} [deps.logger]
 * @returns {(args: {learnerId: string, location?: string}) => Promise<object>}
 */
export function makePrintAgendaHandler({ resolvePersonalCard, realtime, presenceHook = null, clock = () => new Date(), logger = console } = {}) {
  return async ({ learnerId, location } = {}) => {
    const result = await resolvePersonalCard.execute({ learnerId });

    try {
      logger?.info?.('nfc.tap.school_card', {
        location, learnerId, status: result?.status ?? null, printed: result?.printed ?? null,
      });
    } catch { /* the tap outranks the log line */ }

    // Presence for the room lights: every outcome counts (a tap is someone at
    // the desk, printed or not). Detached — never awaited, never throws into
    // the tap; Home Assistant being slow or down must not delay an agenda.
    if (presenceHook) {
      Promise.resolve()
        .then(() => presenceHook.fire({ source: 'card', location, learnerId, event: result?.status ?? null, result: 'present' }))
        .catch(() => {});
    }

    // A tap that printed: the panel says so, so a child at the desk knows the
    // paper is coming (the agenda, or the page a non-reader came for).
    if (result?.status === 'agenda_printed' || result?.status === 'activity_printed') {
      try {
        realtime?.cardPrinted?.({
          learnerId, what: result.status === 'activity_printed' ? 'sheets' : 'agenda', timestamp: clock().getTime(),
        });
      } catch (err) {
        try { logger?.warn?.('nfc.tap.ack_failed', { location, learnerId, error: err?.message }); } catch { /* ignore */ }
      }
    }

    if (result?.status === 'agenda_suppressed') {
      try {
        realtime?.printAgendaReady?.({
          learnerId,
          // Null rather than absent: the panel would rather render "you already
          // have today's agenda" without a countdown than render nothing.
          sinceMinutes: result.sinceMinutes ?? null,
          cooldownMinutes: result.cooldownMinutes ?? null,
          timestamp: clock().getTime(),
        });
      } catch (err) {
        try { logger?.warn?.('nfc.tap.ack_failed', { location, learnerId, error: err?.message }); } catch { /* ignore */ }
      }
    }

    // `print_failed` is the one status that tells the child to scan again —
    // ResolvePersonalCard REPORTS it rather than throwing, so nothing else would
    // release the 30s trigger debounce and the retry it asked for would be
    // swallowed with the handler never invoked. Every other status is a finished
    // answer: a printed agenda and a cooldown suppression both WANT the lockout,
    // and an unknown learner is no more known on the next tap.
    if (result?.status === 'print_failed') return { ...result, retryable: true };

    return result ?? { status: 'unknown' };
  };
}

/** Apply the reader's declared end policy when its reading session expires. */
export function makeReadingTimeoutHandler({ locations = () => ({}), tv = null, logger = console } = {}) {
  return async (session) => {
    const source = locations()?.[session?.location] ?? {};
    if (source.end !== 'tv-off') {
      logger?.info?.('school.reading.timeout-idle', { location: session?.location ?? null, end: source.end ?? null });
      return { action: 'idle' };
    }
    if (!tv?.turnOff) return { action: 'tv-off-unavailable' };
    await tv.turnOff(source.end_location ?? session.location);
    return { action: 'tv-off', location: source.end_location ?? session.location };
  };
}

/**
 * The teardowns after which a learner may still reclaim the reader they left,
 * despite content playing on it — the exemption to D2, stated as an allow-list.
 *
 * Every one of these is the SYSTEM taking the room away from a child who had
 * not finished with it. Deliberately absent: `day-done` (the child handed the
 * room back, and the reader's end policy turned the TV off behind them) and a
 * bare close's `null` (no stated provenance). See the exemption itself for the
 * incident this exists for.
 */
const RECLAIMABLE_CLOSE_REASONS = new Set([
  'timeout',
  'reopen-abandoned',
  'presentation-unacknowledged',
]);

/**
 * The `reading-session` learner action: a preschooler's own card at the
 * living-room reader opens a session scoped to them, and wakes the screen so
 * they can see it.
 *
 * D2 — A READING SESSION NEVER SEIZES THE TV. If unrelated content is already
 * playing at that reader's target, the tap is REFUSED: no session opens,
 * nothing touches the TV, and the movie somebody else is watching keeps
 * playing. The refusal is broadcast so the screen can say something, because
 * the quiet failure here is as bad as the loud one — a child who taps and sees
 * nothing taps harder (invariant 5).
 *
 * "UNRELATED" IS "NO SESSION OPEN AT THIS READER, AND NONE JUST TAKEN FROM
 * THIS LEARNER". Once a reading session is open, its launch card is the only
 * hand-off point: confirmation, loading, playback, celebration, and return all
 * refuse learner cards without changing the authoritative session or its frozen
 * pick. And a reader whose last session the SYSTEM tore down — a sweep timeout,
 * an abandoned reopen, a launch card the screen never painted — still belongs
 * to that learner for `recentlyDeparted`'s window, because the content playing
 * there is most likely the orphaned debris of the session they just lost. That
 * exemption is the ONLY case in which this handler knowingly takes a running
 * screen, and `RECLAIMABLE_CLOSE_REASONS` is its whole scope; see the guard for
 * the 2026-09-11 incident that bought it.
 *
 * AND ONE SCREEN IT MAY ADOPT RATHER THAN TAKE. When the content playing is
 * the book last tapped at this reader with no session to claim it, the card is
 * the other half of that child's act (2026-09-30: seventeen seconds apart), so
 * it asks the TV to ADOPT the running story — same position, credited to them —
 * instead of refusing or re-opening over it. The server only remembers what was
 * tapped; the TV, which knows what it is actually playing, proves it or declines
 * (`resolveAdoptablePlayback`), and a decline restores D2.
 *
 * EVERY DEGRADED PATH OPENS THE SESSION. No playback source wired, a source
 * that throws, a TV that will not wake — all of them let the child in. The only
 * thing that refuses is a POSITIVE answer that content is playing: refusing a
 * four-year-old on a guess is worse than the guess being wrong.
 *
 * @param {object} deps
 * @param {import('#apps/school/ReadingSessionService.mjs').ReadingSessionService} deps.sessions
 * @param {(target: string) => boolean} [deps.isPlaying] - the live "is real
 *   content up on this device" read (`ScreenContentTracker`). Absent means
 *   "nobody can say", which opens the session.
 * @param {(a: {target: string, location: string}) => Promise<object>} [deps.wakeScreen]
 *   - power the reader's screen on and bring the kiosk forward. Deliberately
 *   NOT a content load: the reading widget is already mounted on that screen,
 *   and reloading the page would drop the WebSocket that carries the
 *   presentation request this tap produced.
 * @returns {(args: {learnerId: string, location?: string, target?: string}) => Promise<object>}
 */
export function makeReadingSessionHandler({
  sessions, isPlaying = null, wakeScreen = null, alertAdult = null, realtime = null,
  studyDay = () => null,
  // Optional `({userId, contentId}) => {refuse, lastReadOn, today, noRepeatDays}`;
  // an adopted story is credited, so a recently-read one is not adopted.
  repeatCheck = null,
  clock = () => new Date(), logger = console,
  ackTimeoutMs = 8_000, maxDeliveryAttempts = 2,
  // How long a COLD reader gets to paint its first launch card. On 2026-09-30
  // the Shield's page loaded 11s after the wake call returned and received
  // the card 0.5s before a 2 x 8s budget closed the session as unseen; the
  // child's book, tapped in that window, was refused with nothing on screen.
  // Time-shaped rather than attempt-shaped, because what varies is how long
  // the WebView takes to come up, not how many replays it needs.
  initialDeliveryBudgetMs = 60_000,
  // ONE extension of that budget when the session is HOLDING a book as it runs
  // out. On 2026-12-01 a child's book was held at +27 s, the Shield was in
  // standby, and its page came back 16 s after the 60 s budget closed the
  // session — taking the held book with it. A held book is the one signal the
  // server has that a child is standing at the reader waiting: the wake call
  // reported success in both that failure and the success four minutes
  // earlier, so it cannot tell a waking screen from a lit one. Spent once.
  heldBookExtensionMs = 60_000,
} = {}) {
  if (!sessions) throw new Error('makeReadingSessionHandler requires a sessions store');

  const log = (level, event, data) => {
    try { logger?.[level]?.(event, data); } catch { /* the tap outranks the log line */ }
  };
  const tell = (location, payload) => {
    try {
      const { event: kind, ...announcement } = payload;
      realtime?.readingRoomChanged?.(location, { kind, ...announcement });
    } catch (err) {
      log('warn', 'school.reading.ack-failed', {
        location, event: payload?.event ?? null, error: err?.message ?? String(err),
      });
    }
  };

  return async ({ learnerId, location, target = null } = {}) => {
    if (!location) {
      // A reader with no location cannot own a session, and a session with no
      // reader has no screen to render on. Named, not silently ignored.
      log('warn', 'school.reading.no-location', { learnerId, target });
      return { status: 'reading_session_failed', reason: 'no-location', learnerId: learnerId ?? null };
    }

    const existing = sessions.current(location);
    if (!existing) {
      let busy = false;
      try {
        busy = isPlaying?.(target) === true;
      } catch (err) {
        // Never a refusal on a broken read. See the header.
        log('warn', 'school.reading.playback-unreadable', { location, target, error: err?.message ?? String(err) });
      }
      if (busy) {
        // THE ROOM THE LEARNER JUST LEFT IS THE ONE EXEMPTION TO D2.
        //
        // The refusal protects a movie SOMEBODY ELSE is watching. On 2026-09-11
        // it locked a child out of his own story instead: the sweep closed his
        // session at 17:13:22, his book card landed 1.18s later with no session
        // open and dispatched as ordinary content, and every re-tap of his card
        // was then refused BECAUSE THE CONTENT PLAYING WAS HIS OWN BOOK
        // (17:14:01 and 17:15:02). The refusal is deliberately non-retryable,
        // so tapping harder did nothing at all and recovery needed an adult.
        //
        // There is no way to ask WHAT is playing — `isPlaying` is a bare
        // per-device boolean fed by `screen.presence`, with no content identity
        // on it — so "this learner was the last occupant of this reader" is the
        // proxy, and `recentlyDeparted` is how long that stays true.
        //
        // ONLY THE TEARDOWNS THE SYSTEM IMPOSED. `timeout` is the sweep cutting
        // a child off mid-act; `reopen-abandoned` is that same act one road
        // further along; `presentation-unacknowledged` is a launch card the
        // screen never painted, and re-tapping is the recovery gesture for it.
        // `day-done` is excluded for a different reason than the reopen path
        // excludes it: not because a ceremony would be re-armed, but because a
        // finished day HANDS THE ROOM BACK — the reader's end policy has
        // already turned the TV off, so content playing after it is new, and
        // new content in a room nobody is using belongs to whoever started it.
        // A bare close (`reason: null`) states no provenance and is likewise
        // not exempt; this is an allow-list so a reason added later has to be
        // decided on rather than inherited.
        // IT SPENDS ITSELF. `open()` below drops the room's teardown record, so
        // one exemption is all a given teardown ever buys; a second one costs a
        // second genuine teardown. And it needs no refusal broadcast of its
        // own — the session it opens publishes the launch card, which is a
        // louder acknowledgement of the tap than a toast (invariant 5).
        //
        // WHAT IT DOES NOT DO IS STOP THE ORPHANED STORY. `wakeScreen` is
        // power + foreground and explicitly not a content load, so the story
        // already playing keeps playing; what the child gets back is a session
        // scoped to them, which is what makes their NEXT book scan a claimed,
        // credited pick instead of ordinary content. Whether the launch card
        // wins the screen back from a fullscreen player is unverified on the
        // real set — see the reading-sessions doc's open questions.
        // THE CHILD'S OWN BOOK IS ALREADY PLAYING (2026-09-30). The last
        // thing dispatched at this reader was a book that no session claimed,
        // so the content playing is most likely that story — and the child
        // scanning now is claiming it. Adopt it in place: no launch card, no
        // picker, no restart. The TV proves it is really playing that book
        // before it ACKs; if it cannot, it declines and D2 applies as before.
        let unclaimed = sessions.unclaimedPlay?.(location) ?? null;
        let repeat = null;
        if (unclaimed && typeof repeatCheck === 'function') {
          try {
            const verdict = await repeatCheck({ userId: learnerId, contentId: unclaimed.contentId });
            if (verdict?.refuse) repeat = verdict;
          } catch (err) {
            log('warn', 'school.reading.repeat-check-failed', { location, learnerId, error: err?.message ?? String(err) });
          }
          if (repeat) {
            log('info', 'school.reading.adoption-skipped', {
              location, learnerId, contentId: unclaimed.contentId, reason: 'read-recently', lastReadOn: repeat.lastReadOn,
            });
            unclaimed = null;
          }
        }
        if (unclaimed && typeof sessions.beginAdoption === 'function') {
          const adopting = sessions.beginAdoption({
            location, learnerId, target, contentId: unclaimed.contentId, studyDay: studyDay?.() ?? null,
          });
          if (adopting) {
            const presentation = adopting.pendingPresentation;
            log('info', 'school.reading.adoption-offered', {
              location, learnerId, target, contentId: unclaimed.contentId,
              sessionId: adopting.sessionId, presentationId: presentation.presentationId,
              sinceDispatchMs: clock().getTime() - unclaimed.at,
            });
            // The same loop the orphan adoption uses (`adoptionDelivery.mjs`):
            // a card adoption's story is already running, so the ordinary
            // `maxDeliveryAttempts` is all the screen needs.
            void deliverAdoption({
              sessions, location, learnerId, session: adopting,
              attempts: maxDeliveryAttempts, ackTimeoutMs, origin: 'card', log,
            });
            return {
              status: 'reading_session_adopting', learnerId, location,
              sessionId: adopting.sessionId, presentationId: presentation.presentationId,
              contentId: unclaimed.contentId,
            };
          }
        }
        const departed = sessions.recentlyDeparted?.(location) ?? null;
        const ownRoom = Boolean(learnerId)
          && departed?.session?.learnerId === learnerId
          && RECLAIMABLE_CLOSE_REASONS.has(departed.reason);
        if (!ownRoom && repeat) {
          const contentId = sessions.unclaimedPlay?.(location)?.contentId ?? null;
          // Same courtesy as the interceptor's refusal: what to grab instead.
          const suggestions = Array.isArray(repeat.suggestions) ? repeat.suggestions : [];
          tell(location, {
            event: 'book-refused', reason: 'read-recently', learnerId, location, target, contentId,
            lastReadOn: repeat.lastReadOn, today: repeat.today, noRepeatDays: repeat.noRepeatDays,
            suggestions, at: clock().toISOString(),
          });
          log('info', 'school.reading.book-refused', {
            location, learnerId, reason: 'read-recently', lastReadOn: repeat.lastReadOn,
            noRepeatDays: repeat.noRepeatDays, path: 'adoption',
          });
          log('info', 'school.story-time.refused', {
            learnerId, bookId: contentId, suggestions: suggestions.length, location, path: 'adoption',
          });
          return { status: 'reading_session_refused', reason: 'read-recently', learnerId, location };
        }
        if (!ownRoom) {
          tell(location, {
            event: 'session-refused', reason: 'content-playing', learnerId, location, target,
            at: clock().toISOString(),
          });
          log('info', 'school.reading.session-refused', {
            location, learnerId, target, reason: 'content-playing',
            // Why the exemption did NOT apply, so a refusal in the field can be
            // told from a bug in the exemption without re-deriving the state.
            // Null on both means the room had no recent occupant at all.
            departedLearnerId: departed?.session?.learnerId ?? null,
            departedReason: departed?.reason ?? null,
          });
          // Not retryable: the movie will still be playing on the next tap, and a
          // released debounce would only let a child tap through the refusal.
          return { status: 'reading_session_refused', reason: 'content-playing', learnerId, location };
        }
        // Logged as its own event, not as a field on the refusal: the refusal
        // line does not fire here, and a seizure of the TV — which this is, on
        // purpose — must be findable in the log store on its own name.
        log('info', 'school.reading.refusal-exempted', {
          location, learnerId, target,
          closeReason: departed.reason,
          closedSessionId: departed.session?.sessionId ?? null,
          sinceCloseMs: clock().getTime() - departed.closedAt,
          consequence: 'the child gets their own room back instead of a refusal they cannot retry',
        });
      }
    }

    // A card while a book waits on deck re-scopes THAT book to this child —
    // the playing story keeps its own attribution (D4) — and is not a refusal.
    if (existing && existing.onDeck && typeof sessions.rescopeOnDeck === 'function') {
      const rescoped = sessions.rescopeOnDeck(location, learnerId);
      if (rescoped) {
        log('info', 'school.reading.on-deck-rescoped-by-card', {
          location, learnerId, contentId: rescoped.onDeck?.contentId ?? null, currentLearnerId: existing.learnerId,
        });
        return {
          status: 'reading_on_deck_rescoped', learnerId, location,
          contentId: rescoped.onDeck?.contentId ?? null, sessionId: existing.sessionId,
        };
      }
    }

    if (existing && !sessions.isSwitchable(location)) {
      tell(location, {
        event: 'session-switch-refused', reason: 'not-at-launch-card',
        learnerId, currentLearnerId: existing.learnerId,
        currentSessionId: existing.sessionId, state: existing.state,
        location, target, at: clock().toISOString(),
      });
      log('info', 'school.reading.session-switch-refused', {
        location, requestedLearnerId: learnerId,
        currentLearnerId: existing.learnerId,
        currentSessionId: existing.sessionId, state: existing.state,
        reason: 'not-at-launch-card',
      });
      return {
        status: 'reading_session_refused', reason: 'not-at-launch-card',
        learnerId, location, currentLearnerId: existing.learnerId,
        sessionId: existing.sessionId, state: existing.state,
      };
    }

    // A rendered prompt already owns a live screen. Present the new face now,
    // without the slow power/foreground path; the service keeps the old learner
    // authoritative until the exact candidate presentation is ACKed.
    if (existing) {
      const requested = sessions.beginSwitch({ location, learnerId, target });
      if (!requested) {
        return { status: 'reading_session_refused', reason: 'switch-raced', learnerId, location };
      }
      if (requested.noChange) {
        return {
          status: 'reading_session_open', learnerId: existing.learnerId,
          location, woke: null, sessionId: existing.sessionId,
        };
      }
      const { presentation } = requested;
      void (async () => {
        for (let attempt = 1; attempt <= maxDeliveryAttempts; attempt += 1) {
          if (await sessions.waitForAcknowledgement(presentation.presentationId, ackTimeoutMs)) {
            log('info', 'school.reading.session-switch-applied', {
              location, learnerId, sessionId: presentation.sessionId,
              presentationId: presentation.presentationId, attempt,
            });
            return;
          }
          if (attempt < maxDeliveryAttempts) sessions.reannounce(location, presentation.presentationId);
        }
        // The ACK can win the narrow race between the final deadline and this
        // rollback. Only alert when this exact candidate was still pending and
        // therefore really was rolled back.
        const rollback = sessions.rollbackPresentation(location, presentation.presentationId);
        if (!rollback) return;
        try {
          await alertAdult?.({
            location, target, learnerId, sessionId: presentation.sessionId,
            presentationId: presentation.presentationId, reason: 'switch-unacknowledged',
          });
        } catch (err) {
          log('warn', 'school.reading.delivery-alert-failed', { location, error: err?.message ?? String(err) });
        }
      })();
      return {
        status: 'reading_session_presenting', learnerId, location, woke: null,
        sessionId: presentation.sessionId, presentationId: presentation.presentationId,
      };
    }

    // No session exists: reserve the reader before the potentially long wake.
    // Book taps in this interval must not escape to ordinary playback.
    const session = sessions.open({ location, learnerId, target, state: 'starting' });

    let woke = null;
    let wakeMs = null;
    if (wakeScreen) {
      const wakeStartedAt = clock().getTime();
      try {
        woke = await wakeScreen({ target, location });
      } catch (err) {
        // §9: the card tap must still answer. The screen may well be on
        // already; a wake that failed is a log line and a flag on the answer,
        // never a refused session.
        log('warn', 'school.reading.wake-failed', { location, target, error: err?.message ?? String(err) });
        woke = { ok: false, error: err?.message ?? String(err) };
      }
      wakeMs = clock().getTime() - wakeStartedAt;
    }

    // A late wake from a superseded card must not revive the newer learner's
    // session. `activate` compares the reservation id before publishing.
    const active = sessions.activate(location, session.sessionId);

    // `wakeMs` is the wake CALL's latency, recorded plainly. The reservation
    // was created before this call, but the visible presentation is published
    // only by `activate` after wake returns. On 2026-08-28 wake took 19 seconds,
    // and the only way to know that was to subtract log timestamps by hand.
    //
    // IT IS NOT A VERDICT, AND AN EARLIER VERSION OF THIS LINE PRETENDED IT
    // WAS. A `broadcastLikelyMissed` boolean derived from a 1.5s threshold was
    // wrong on its face: `prepareForContent` spends ~13.5s on the HEALTHY path
    // (FKB foreground verification alone took 11.97s in the incident), so a TV
    // that was already on, already subscribed, and received the broadcast
    // perfectly would still have been flagged and warned about. A field that
    // fires on every ordinary tap teaches you to ignore it.
    //
    // Whether the screen actually painted that presentation is answered by
    // the compare-and-swap ACK below; until then this stays a measurement and
    // does not editorialise.
    log('info', 'school.reading.session-opened', {
      location, learnerId, target, replaced: null,
      wakeMs,
      woke: woke ? woke.ok !== false : null,
    });
    // The initial wake is intentionally outside this retry loop: power-on is
    // expensive and can disturb a person using the TV. Recovery replays the
    // exact presentation and re-foregrounds the already-selected reader a
    // bounded number of times. The card tap has already received its answer;
    // delivery continues without holding the trigger request open.
    if (active?.pendingPresentation?.presentationId) {
      let attempts = Math.max(
        maxDeliveryAttempts,
        ackTimeoutMs > 0 ? Math.ceil(Math.max(0, initialDeliveryBudgetMs) / ackTimeoutMs) : 0,
      );
      let budgetMs = initialDeliveryBudgetMs;
      let extended = false;
      void (async () => {
        const presentation = active.pendingPresentation;
        for (let attempt = 1; attempt <= attempts; attempt += 1) {
          if (await sessions.waitForAcknowledgement(presentation.presentationId, ackTimeoutMs)) {
            log('info', 'school.reading.delivery-acknowledged', {
              location, sessionId: presentation.sessionId,
              presentationId: presentation.presentationId, attempt, extended,
            });
            return;
          }
          if (attempt === attempts) {
            const now = sessions.current(location);
            const held = now?.pendingPresentation?.presentationId === presentation.presentationId
              ? now.heldPick ?? null
              : null;
            if (extended || !held || !(heldBookExtensionMs > 0) || !(ackTimeoutMs > 0)) break;
            extended = true;
            attempts += Math.ceil(heldBookExtensionMs / ackTimeoutMs);
            budgetMs += heldBookExtensionMs;
            log('warn', 'school.reading.delivery-extended', {
              location, learnerId, sessionId: presentation.sessionId,
              presentationId: presentation.presentationId, reason: 'book-held',
              heldContentId: held.contentId ?? null, extensionMs: heldBookExtensionMs, attempts,
            });
            // One more re-foreground for the extension: the screen the first
            // budget could not reach may have been asleep through it.
            try { await wakeScreen?.({ target, location, prepareOnly: true }); } catch (err) {
              log('warn', 'school.reading.delivery-replay-wake-failed', { location, attempt: attempt + 1, extension: true, error: err?.message ?? String(err) });
            }
          }
          // Re-foreground only as often as before the budget grew. A cold
          // WebView is not helped by `toForeground` every eight seconds, and
          // the page reload seen at 18:31:07 on 2026-09-30 is not a thing to
          // provoke more of. Later attempts only replay the presentation.
          if (attempt < maxDeliveryAttempts) {
            try { await wakeScreen?.({ target, location, prepareOnly: true }); } catch (err) {
              log('warn', 'school.reading.delivery-replay-wake-failed', { location, attempt: attempt + 1, error: err?.message ?? String(err) });
            }
          }
          sessions.reannounce(location, presentation.presentationId);
        }
        log('error', 'school.reading.delivery-unacknowledged', {
          location, learnerId, sessionId: presentation.sessionId,
          presentationId: presentation.presentationId, attempts, budgetMs, extended,
        });
        const current = sessions.current(location);
        let closed = null;
        if (current?.pendingPresentation?.presentationId === presentation.presentationId) {
          closed = sessions.close(location, { reason: 'presentation-unacknowledged' });
        }
        if (!closed) return;
        try { await alertAdult?.({ location, target, learnerId, sessionId: presentation.sessionId }); } catch (err) {
          log('warn', 'school.reading.delivery-alert-failed', { location, error: err?.message ?? String(err) });
        }
      })();
    }
    return {
      status: 'reading_session_presenting',
      learnerId: (active ?? session).learnerId,
      location: (active ?? session).location,
      // `null` when nothing was asked to wake; `false` only when something was
      // asked and could not. The two are different answers.
      woke: wakeScreen ? woke?.ok !== false : null,
      sessionId: (active ?? session).sessionId,
      presentationId: active?.pendingPresentation?.presentationId ?? null,
    };
  };
}

export default { makePrintAgendaHandler, makeReadingSessionHandler, makeReadingTimeoutHandler };

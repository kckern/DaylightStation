/**
 * RunSelfServiceAction — the launch card's one button, actually doing
 * something (self-service access codes design, §4; decision D7).
 *
 * `ResolveAccessCode` (`/resolve`) reads and only reads. This is the other
 * half. The child has pressed a button, so this is where a session may be
 * opened for real and a use case may be called.
 *
 * IT DOES NOT GO THROUGH `ResolveScanAction` (D7, and that decision was
 * reversed once already — do not reverse it back). Every exit from that file
 * is PAPER-shaped: `#slip` prints a thermal notice, `#play` prints "When it
 * finishes, scan your card for the questions." Reusing it byte-identically
 * means the keypad spits a thermal slip on every tap; suppressing the slips
 * means the outcomes differ by construction anyway. So this file calls the
 * SAME use cases directly — `IssueDocument`, `DispatchMedia`,
 * `OpenRemediation`, `DoNowService` — and `ResolveScanAction`, the file with
 * the highest blast radius in the subsystem, is not touched.
 *
 * FOUR RULES IT HOLDS
 *
 * 1. **THE SYNTHETIC ID NEVER LEAVES THE CARD.** When the plan entry had no
 *    session, `ResolveAccessCode` decides the card against a synthetic
 *    `created` state whose id is the literal string `'synthetic:unopened'`
 *    (named so it cannot be mistaken for a plausible session id). That string
 *    must never reach a use case. `ensureSession` runs FIRST, here, because a
 *    button press is the moment the work really starts — which is the whole
 *    point of splitting `/resolve` from `/act`.
 *
 * 2. **THE PRINT DEBOUNCE GETS WORDS.** `IssueDocument` answers a re-print
 *    inside `printCooldownMinutes` with `status: 'debounced'`,
 *    `document: null` and `message: ''`. That silence is deliberate and
 *    correct for thermal slips (see its own comment — do not "fix" it there).
 *    On a screen the same silence is a child tapping a button and nothing
 *    happening with nothing to explain why, so the sentence is supplied here.
 *
 * 3. **PRINTING NEVER RETIRES WORK.** Only an OMR/grade event does
 *    (`offerSession.mjs`). `IssueDocument`'s ISSUABLE set accepts `issued` and
 *    `reprinted` precisely so a lost or garbled sheet can be reprinted as
 *    often as needed — so "Did it print? -> No" routes straight back here for
 *    another `print`, and nothing in this file closes work on a print.
 *
 * 4. **NEVER A DEAD END.** Every path returns a sentence a child can act on —
 *    an unknown code, an expired one, a button that is no longer on the card,
 *    a use case that throws, a collaborator that was never wired. Nothing
 *    thrown escapes `execute`; a keypad that answers an HTTP status to a
 *    seven-year-old is the failure this subsystem exists to avoid.
 *
 * DoNow's own wording is shown VERBATIM (`DoNowService.mjs`): `dispatched |
 * pending_approval | denied | failed` each carry a sentence that already names
 * the real surface through that surface's own adapter label. Re-wording it
 * here would re-introduce the hardcoded "Go to the Portal" that lied for every
 * program that was never on the Portal.
 */
import { createEvent } from "../../domain/sessions/sessionEvents.mjs";
import { shortId } from '#system/utils/id.mjs';
import { ensureSession } from "./offerSession.mjs";
import { SYNTHETIC_SESSION_ID } from "./ResolveAccessCode.mjs";
import {
  TELL_A_GROWN_UP, printSessionSheet, reportUseCaseResult, unwiredAnswer, threwAnswer,
  printFreshSheet, openRemediationSession, retryAnswer,
} from "./printSessionSheet.mjs";

/** The buttons that act on a work session, and therefore need a real one. */
const NEEDS_SESSION = new Set(['print', 'play', 'launch', 'screen', 'retry']);

/** The card moved on under the child's finger — recompute and type again. */
const MOVED_ON = 'That is not what this lesson needs now. Type your code again.';

/**
 * `IssueDocument` status -> panel answer lives in `printSessionSheet.mjs`
 * (`PRINT_RESULTS`), shared with `IssueSubjectNext` so the keypad and the
 * Portal's "print my next sheet" say the same thing about the same printer.
 */

/** `DispatchMedia` status -> the same, for the same reason. */
const PLAY_RESULTS = Object.freeze({
  dispatched: { outcome: 'done', sentence: null },
  already_playing: { outcome: 'done', sentence: null },
  already_done: { outcome: 'refused', sentence: 'You already watched this one. Type your code again to see what is next.' },
  // The refusals here are several different sentences, one of which ("… did
  // not answer. Scan your card to try again.") is a scanner instruction. One
  // panel sentence for all of them; the real message goes to the log.
  unavailable: { outcome: 'failed', sentence: 'We could not start the video. Tell a grown-up.' },
});

/** DoNow decision -> outcome. `denied` is "busy, come back", not "broken". */
const LAUNCH_OUTCOMES = Object.freeze({
  dispatched: 'done', pending_approval: 'pending', denied: 'refused', failed: 'failed',
});

export class RunSelfServiceAction {
  #resolver; #sessions; #issue; #media; #remediation; #donow; #close; #launchers; #companions; #companionHandlers;
  #newSessionId; #clock; #logger; #tokens; #mountAcknowledgements; #mountReceiptIssuer;
  #printMakeupAgenda; #claimMakeupLesson;

  /**
   * @param {object} deps
   * @param {import('./ResolveAccessCode.mjs').ResolveAccessCode} deps.resolveAccessCode
   *   the SAME instance `/resolve` answers from, so the card this acts on is
   *   the card the child is looking at — recomputed, never remembered.
   * @param {import('../ports/IWorkSessionRepository.mjs').IWorkSessionRepository} deps.sessions
   * @param {import('./IssueDocument.mjs').IssueDocument} [deps.issueDocument]
   * @param {import('./DispatchMedia.mjs').DispatchMedia} [deps.dispatchMedia]
   * @param {import('./OpenRemediation.mjs').OpenRemediation} [deps.openRemediation]
   * @param {import('../../donow/DoNowService.mjs').DoNowService} [deps.donow]
   * @param {Map<string, import('../ports/IProgramLauncher.mjs').IProgramLauncher>} [deps.launchers]
   *   program id -> launcher, the SAME map `ResolveScanAction` gets. Without
   *   it this use case cannot tell a Portal program from a garage one and
   *   would tell every child their work is opening on the screen in front of
   *   them — see `#program`.
   * @param {import('./CloseSessionOutcome.mjs').CloseSessionOutcome} [deps.closeSessionOutcome]
   *   honours a `launch:` unit the moment DoNow reports `dispatched`, as
   *   `ResolveScanAction#dispatchLaunch` does — never with `signedOffBy`, that
   *   claim belongs to a grown-up and not to a keypad.
   * @param {import('../ports/ITokenRegistry.mjs').ITokenRegistry} [deps.tokens]
   *   the SAME registry `/resolve` reads, so a use is counted against the very
   *   record the cap is read from. Optional-degrading like every collaborator
   *   below: absent, codes simply are not spent — the panel keeps working and
   *   the cap is the thing that stops applying, which is the right direction
   *   for a missing dependency to fail.
   * @param {import('./PrintMakeupAgenda.mjs').PrintMakeupAgenda} [deps.printMakeupAgenda]
   *   prints the makeup sheet for a typed `makeup_print` code's Print button
   * @param {import('./ClaimMakeupLesson.mjs').ClaimMakeupLesson} [deps.claimMakeupLesson]
   *   pins a makeup-sheet ticket's session to its missed day; absent, makeup
   *   work counts for today as before
   * @param {() => string} [deps.newSessionId]
   * @param {() => Date} [deps.clock]
   * @param {object} [deps.logger]
   *
   * Every collaborator but `resolveAccessCode` and `sessions` is
   * OPTIONAL-DEGRADING: absent, the button it backs answers "Tell a grown-up"
   * rather than crashing or phantom-succeeding. Same posture `donow` already
   * has in `ResolveScanAction`.
   */
  constructor({
    resolveAccessCode, sessions,
    issueDocument = null, dispatchMedia = null, openRemediation = null,
    donow = null, closeSessionOutcome = null, launchers = new Map(), companions = null, companionHandlers = null,
    tokens = null, mountAcknowledgements = false, mountReceiptIssuer = null,
    printMakeupAgenda = null, claimMakeupLesson = null,
    newSessionId = () => `ses_${shortId(8)}`,
    clock = () => new Date(), logger = console,
  } = {}) {
    if (!resolveAccessCode || !sessions) {
      throw new Error('RunSelfServiceAction requires resolveAccessCode and sessions');
    }
    this.#resolver = resolveAccessCode;
    this.#sessions = sessions;
    this.#tokens = tokens;
    this.#mountAcknowledgements = mountAcknowledgements;
    this.#mountReceiptIssuer = mountReceiptIssuer;
    this.#issue = issueDocument;
    this.#media = dispatchMedia;
    this.#remediation = openRemediation;
    this.#donow = donow;
    this.#close = closeSessionOutcome;
    this.#launchers = launchers instanceof Map ? launchers : new Map();
    this.#companions = companions;
    this.#companionHandlers = companionHandlers;
    this.#printMakeupAgenda = printMakeupAgenda;
    this.#claimMakeupLesson = claimMakeupLesson;
    this.#newSessionId = newSessionId;
    this.#clock = clock;
    this.#logger = logger;
  }

  /**
   * @param {object} args
   * @param {string} args.code - the six digits the card was opened with
   * @param {string|{kind: string}} args.action - the button that was pressed
   * @returns {Promise<{outcome: 'done'|'debounced'|'pending'|'mount'|'refused'|'failed',
   *                    sentence: string, action: string|null,
   *                    sessionId: string|null, effect: object|null,
   *                    transition: 'confirm-print'|'mount'|'message'|'close'}>}
   *   `sentence` is ALWAYS a non-empty sentence to put in front of a child.
   *   `mount` means the panel opens it itself (a bank quiz, a program) and
   *   `effect` carries what it needs to do so. `sessionId` is always a REAL
   *   session id or null — never the card's synthetic marker.
   */
  async execute({ code, action, deviceId = null, mountProtocol = null } = {}) {
    const kind = typeof action === 'string' ? action : (action?.kind ?? null);
    // Filled in by `#run` once a real action is under way, so the spend below
    // can happen HERE, where the outcome is finally known, without threading a
    // return value through every branch of a method with a dozen exits.
    const spend = { deviceId, mountProtocol };
    let result;
    try {
      result = await this.#run({ code, kind, spend });
    } catch (error) {
      // The outer net. Every branch below has its own catch with better
      // words; this one exists so that no throw at all can reach the router.
      this.#logger.error?.('school.selfservice.action.failed', {
        stage: 'run', action: kind, error: error?.message ?? String(error),
      });
      result = { outcome: 'failed', sentence: TELL_A_GROWN_UP, effect: null };
    }
    if (spend.reservation && result.outcome !== 'mount') {
      try { await this.#tokens.settleMountUse(spend.token, { ...spend.reservation, mounted: false, at: this.#clock().toISOString() }); }
      catch { this.#logger.warn?.('school.selfservice.mount-release-pending', { deviceId, action: kind }); }
    }
    const answer = {
      ...(result.outcome === 'mount' && spend.receipt ? { mountProtocol: 1, mountReceipt: spend.receipt, mountExpiresAt: spend.reservation.expiresAt } : {}),
      outcome: result.outcome,
      // THE NON-EMPTY SENTENCE IS AN INVARIANT, not a convention every branch
      // is trusted to keep. No path below produces a blank one today, but the
      // panel's play/launch branch shows whatever arrives with no fallback of
      // its own — so this is the only thing standing between a use case that
      // one day answers `message: ''` and a card with nothing on it. Enforced
      // once, here, so a branch added later is safe by construction.
      sentence: (typeof result.sentence === 'string' && result.sentence.trim())
        ? result.sentence : TELL_A_GROWN_UP,
      action: kind,
      sessionId: result.sessionId ?? null,
      effect: result.effect ?? null,
      transition: result.transition
        ?? (result.outcome === 'mount' ? 'mount' : 'message'),
    };
    this.#logger.info?.('school.selfservice.action.run', {
      action: kind, outcome: answer.outcome, sessionId: answer.sessionId,
      status: answer.effect?.status ?? answer.effect?.decision ?? null,
    });
    if (answer.outcome === 'mount') this.#logger.info?.('school.selfservice.program.mount-prepared', {
      action: kind, deviceId, learnerId: spend.learnerId, programId: answer.effect?.programId ?? null,
      mountProtocol: answer.mountProtocol ?? 0, at: this.#clock().toISOString(),
    });
    await this.#spendCode(spend, answer.outcome);
    return answer;
  }

  /**
   * Count one use of the code, at the ONE moment that means anything: a button
   * press that actually opened something.
   *
   * NOT ON `/resolve`. That route is read-only by contract, and this method's
   * caller re-resolves the same code on the way in — so counting there would
   * spend two uses for every one interaction a child has.
   *
   * NOT ON A FAILURE EITHER. A printer that would not answer gives the child
   * nothing, and charging them for it turns an outage into a lockout. The
   * counter measures what a child GOT, not what they attempted.
   *
   * Never throws: a registry that will not record a use must not retract work
   * that already happened. The child has their sheet; losing the count is the
   * cheaper of the two failures, and it is logged so it is not silent.
   */
  async #spendCode(spend, outcome) {
    const token = spend?.token ?? null;
    if (!token || spend.reservation || outcome === 'failed' || outcome === 'refused') return;
    if (typeof this.#tokens?.recordUse !== 'function') return;
    try {
      await this.#tokens.recordUse(token, { at: this.#clock().toISOString() });
    } catch (error) {
      this.#logger.warn?.('school.selfservice.code.use-unrecorded', {
        error: error?.message ?? String(error),
      });
    }
  }

  async #run({ code, kind, spend = null }) {
    let resolved;
    try {
      resolved = await this.#resolver.resolve({ code });
    } catch (error) {
      this.#logger.error?.('school.selfservice.action.failed', {
        stage: 'resolve', action: kind, error: error?.message ?? String(error),
      });
      return { outcome: 'failed', sentence: TELL_A_GROWN_UP };
    }

    const { card, resolution, record } = resolved ?? {};
    // An unknown, expired or revoked code already carries its own sentence
    // ("Try again."), and so does a backend that would not answer. Reusing
    // them keeps the keypad saying one thing about one code.
    if (!card?.ok) return { outcome: 'refused', sentence: card?.sentence || TELL_A_GROWN_UP };

    // RECOMPUTED, NEVER REMEMBERED. Between the card rendering and the tap,
    // the state can have moved (a sibling's scan, a video that finished, the
    // study day rolling over). A button that is no longer on the card is
    // refused — but refused in words, with the child told what to do next.
    const offered = (card.actions ?? []).find((a) => a.kind === kind);
    if (!offered) {
      this.#logger.info?.('school.selfservice.action.not-offered', {
        action: kind, offered: (card.actions ?? []).map((a) => a.kind),
      });
      return { outcome: 'refused', sentence: MOVED_ON };
    }

    // The way out of the card. No session, no use case, nothing recorded —
    // the code stays valid and the panel goes back to the keypad. Looking at a
    // card and leaving has always been free, and a counter that charged for it
    // would spend a child's code on their own second thoughts.
    if (kind === 'exit') {
      return { outcome: 'done', sentence: 'Okay — see you next time.', transition: 'close' };
    }

    // Past `exit`, a real action is about to run. Handed to `execute`, which
    // spends it only if the action actually delivered something.
    if (spend) { spend.token = record?.token ?? null; spend.learnerId = card.learner; }

    const programId = offered.target ?? resolution?.programId ?? null;
    let portalProgram = false;
    if (this.#mountAcknowledgements && kind === 'program') {
      try { portalProgram = this.#launchers.get(programId)?.surface === 'portal'; }
      catch { /* #program retains its established safe remote-dispatch fallback. */ }
    }
    const localMount = kind === 'screen' || kind === 'companion'
      || (kind === 'retry' && offered.operation === 'screen') || portalProgram;
    if (this.#mountAcknowledgements && localMount) {
      if (spend.mountProtocol !== 1) return { outcome: 'refused', sentence: 'Refresh this screen, then try your code again.' };
      if (!this.#mountReceiptIssuer || !spend.deviceId || !spend.token) return { outcome: 'failed', sentence: TELL_A_GROWN_UP };
      const at = this.#clock().toISOString();
      const reservation = { useId: `mount_${shortId(24)}`, deviceId: spend.deviceId, learnerId: card.learner, action: kind, at, expiresAt: new Date(Date.parse(at) + 120_000).toISOString() };
      const reserved = await this.#tokens.reserveMountUse(spend.token, reservation);
      if (!reserved.reserved) return { outcome: 'refused', sentence: 'That code is already opening. Wait a moment and try again.' };
      spend.reservation = reservation;
      spend.receipt = this.#mountReceiptIssuer.issue({ ...reservation, token: spend.token });
    }

    if (kind === 'companion' && resolution?.kind === 'companion') {
      const answer = await this.#companionHandlers?.open?.({ offer: resolution.offer });
      if (!answer) {
        this.#logger.warn?.('school.selfservice.companion.unwired', {
          offerId: resolution.offer?.id ?? null,
        });
      }
      return answer ?? { outcome: 'failed', sentence: TELL_A_GROWN_UP };
    }

    if (kind === 'program') {
      return this.#program({
        programId: offered.target ?? resolution?.programId ?? null,
        unitId: resolution?.unit?.unitId ?? null,
        corpusId: resolution?.unit?.programInstance ?? null,
        learnerId: card.learner,
      });
    }

    if (resolution?.kind === 'bulk_print' && kind === 'print') {
      return this.#bulkPrint(resolution);
    }

    if (resolution?.kind === 'makeup_print' && kind === 'print') {
      return this.#makeupPrint(resolution);
    }

    if (!NEEDS_SESSION.has(kind) || resolution?.kind !== 'move') {
      // Only reachable if `offeredActions` grows a kind this file has not been
      // taught. Say something rather than fall off the end.
      this.#logger.warn?.('school.selfservice.action.unhandled', { action: kind, kind: resolution?.kind ?? null });
      return { outcome: 'refused', sentence: MOVED_ON };
    }

    // RULE 1. The card may have been decided against a synthetic state; the
    // button press is what earns a real session.
    let session;
    try {
      session = await ensureSession({
        entry: resolution.entry,
        learnerId: card.learner,
        nowIso: this.#clock().toISOString(),
        sessions: this.#sessions,
        newSessionId: this.#newSessionId,
      });
    } catch (error) {
      this.#logger.error?.('school.selfservice.action.failed', {
        stage: 'ensure-session', action: kind, error: error?.message ?? String(error),
      });
      return { outcome: 'failed', sentence: TELL_A_GROWN_UP };
    }

    const sessionId = session?.sessionId;
    // Belt and braces on rule 1: whatever happened above, the id that goes on
    // to a use case is a real one. Handing `'synthetic:unopened'` to
    // `IssueDocument` would print against a session that does not exist.
    if (typeof sessionId !== 'string' || !sessionId || sessionId === SYNTHETIC_SESSION_ID) {
      this.#logger.error?.('school.selfservice.action.no-session', { action: kind, sessionId: sessionId ?? null });
      return { outcome: 'failed', sentence: TELL_A_GROWN_UP };
    }

    // A makeup-sheet ticket's work counts for the day it was printed for
    // (`ClaimMakeupLesson`). Never on a retry: that opens a fresh session
    // whose claim, if any, comes from its own ticket.
    if (kind !== 'retry') await this.#claimMakeup({ record, sessionId });

    const learnerId = card.learner;
    switch (kind) {
      case 'print': return this.#print(sessionId);
      case 'retry': return this.#retry({
        sessionId,
        offered,
        learnerId,
        unit: resolution.unit,
      });
      case 'play': return this.#play(sessionId, offered.target ?? null);
      case 'launch': return this.#launch({ sessionId, learnerId, launch: resolution.unit?.launch });
      case 'screen': return this.#screen({ sessionId, learnerId, unit: resolution.unit });
      default:
        this.#logger.warn?.('school.selfservice.action.unhandled', { action: kind });
        return { outcome: 'refused', sentence: MOVED_ON };
    }
  }

  /**
   * Claim the session for the missed day a makeup-sheet ticket names. Only a
   * ticket whose subject carries a non-empty `makeupFor` claims; every other
   * code leaves the lesson as today's. `ClaimMakeupLesson` never throws.
   */
  async #claimMakeup({ record, sessionId }) {
    const forDays = record?.subject?.makeupFor;
    if (!this.#claimMakeupLesson || !Array.isArray(forDays) || !forDays.length) return;
    await this.#claimMakeupLesson.execute({
      sessionId, learnerId: record.subject.learnerId, subject: record.subject.subject, forDays,
    });
  }

  /**
   * The sheet. No print-or-screen fallback here on purpose: the card already
   * made that judgement once (`offeredActions` takes `bankPrintable` from
   * `IssueDocument.canIssueBank`), and a `print` that is not on the card is
   * refused above — so re-deciding it would be the duplicated judgement
   * `offerSession.mjs` records deleting after it drifted.
   */
  async #print(sessionId) {
    return printSessionSheet({ issueDocument: this.#issue, sessionId, logger: this.#logger });
  }

  /**
   * The makeup sheet, recomputed at the press (`PrintMakeupAgenda`): a subject
   * made up between the card and the tap is not printed.
   */
  async #makeupPrint({ learnerId }) {
    if (!this.#printMakeupAgenda) return { outcome: 'failed', sentence: TELL_A_GROWN_UP };
    let result;
    try {
      result = await this.#printMakeupAgenda.execute({ learnerId });
    } catch (error) {
      this.#logger.error?.('school.selfservice.makeup.print-failed', { learnerId, error: error?.message ?? String(error) });
      return { outcome: 'failed', sentence: 'The printer did not answer. Try that again in a minute.' };
    }
    if (result?.printed) return { outcome: 'done', sentence: 'Printing your makeup sheet.', sessionId: null, effect: result };
    if (result?.reason === 'nothing_to_make_up') {
      return { outcome: 'refused', sentence: 'Nothing to make up. Well done!', sessionId: null, effect: result };
    }
    return { outcome: 'failed', sentence: 'The printer did not answer. Try that again in a minute.', sessionId: null, effect: result };
  }

  /**
   * The bulk-print fan-out (Task 5's `resolution.kind === 'bulk_print'`): one
   * access code that named several subjects at once, one printer run per
   * subject. Each `ref` gets its OWN `ensureSession` — rule 1 applies per
   * subject, not once for the batch, because each `ref.entry` may or may not
   * already have a real session — and then its own `IssueDocument` call. One
   * ref's failure must not stop the rest: a sibling code that would have
   * printed five sheets should not lose four of them because the third's
   * session could not be opened.
   *
   * This does NOT go through `PRINT_RESULTS` / `#report` — those speak for a
   * single card's outcome. The outcome here is an aggregate over `refs`, so it
   * is judged separately, per the design's outcome table.
   */
  async #bulkPrint(resolution) {
    const { learnerId, refs } = resolution;
    this.#logger.info?.('school.selfservice.bulk.print.start', { learnerId, refCount: refs.length });

    const results = [];
    for (const ref of refs) {
      try {
        const session = await ensureSession({
          entry: ref.entry, learnerId,
          nowIso: this.#clock().toISOString(),
          sessions: this.#sessions, newSessionId: this.#newSessionId,
        });
        const result = await this.#issue.execute({ sessionId: session.sessionId });
        const status = result?.status ?? 'unavailable';
        this.#logger.info?.('school.selfservice.bulk.print.ref', {
          subject: ref.subject, status, artifactId: result?.artifactId ?? null,
        });
        results.push({ subject: ref.subject, title: ref.title, status, artifactId: result?.artifactId ?? null, pageCount: result?.pageCount ?? null });
      } catch (error) {
        this.#logger.error?.('school.selfservice.bulk.print.ref', {
          subject: ref.subject, status: 'error', error: error.message,
        });
        results.push({ subject: ref.subject, title: ref.title, status: 'error', artifactId: null, pageCount: null });
      }
    }

    const succeeded = results.filter((r) => r.status === 'issued' || r.status === 'reprinted').length;
    const debounced = results.filter((r) => r.status === 'debounced').length;
    const failed = results.length - succeeded - debounced;

    let outcome;
    let sentence;
    if (succeeded > 0) {
      outcome = 'done';
      sentence = failed > 0
        ? `${succeeded} of ${results.length} sheets printed — ${failed} could not print.`
        : `${succeeded} ${succeeded === 1 ? 'sheet' : 'sheets'} printed.`;
    } else if (debounced === results.length) {
      outcome = 'debounced';
      sentence = "They're already on the way — give it a minute.";
    } else if (results.every((r) => r.status === 'already_done')) {
      outcome = 'refused';
      sentence = 'Those are all finished.';
    } else {
      outcome = 'failed';
      sentence = 'The printer did not answer. Try that again in a minute.';
    }

    this.#logger.info?.('school.selfservice.bulk.print.done', { succeeded, failed, debounced, outcome });

    return {
      outcome,
      sentence,
      sessionId: null,
      effect: { results },
    };
  }

  /**
   * A FRESH session with a fresh variant, never another operation against the
   * graded one. `OpenRemediation` opens the replacement; then the action's
   * declared `operation` runs against THAT session. Paper prints, media plays,
   * banks mount, and launches dispatch exactly as a fresh created card would.
   */
  async #retry({ sessionId, offered, learnerId, unit }) {
    const operation = offered?.operation ?? 'print';
    // Paper is the shared step (`printFreshSheet`), the same one
    // `IssueSubjectNext` prints a retry through.
    if (operation === 'print') {
      return printFreshSheet({
        openRemediation: this.#remediation, issueDocument: this.#issue, sessionId,
        refusedSentence: MOVED_ON, logger: this.#logger,
      });
    }
    const { answer, opened } = await openRemediationSession({
      openRemediation: this.#remediation, sessionId, refusedSentence: MOVED_ON, logger: this.#logger,
    });
    if (answer) return answer;

    const fresh = opened.newSessionId;
    let result;
    switch (operation) {
      case 'play':
        result = await this.#play(fresh, offered.target ?? null);
        break;
      case 'screen':
        result = await this.#screen({ sessionId: fresh, learnerId, unit });
        break;
      case 'launch':
        result = await this.#launch({ sessionId: fresh, learnerId, launch: unit?.launch });
        break;
      default:
        return {
          outcome: 'refused', sentence: MOVED_ON, sessionId: fresh,
          effect: { status: 'unsupported-remediation-operation', operation: offered?.operation ?? null },
          transition: 'message',
        };
    }
    return retryAnswer({ result, sessionId, opened, operation });
  }

  /**
   * The video, at the room the button named. `target` is the card's own
   * (`selfService.mediaSurface`), so a household that configured a surface
   * `DispatchMedia` does not know gets that use case's own refusal in words
   * rather than a video in the wrong room; with no surface configured the
   * target is null and `DispatchMedia` picks its single child-selectable
   * target, exactly as the scan path does.
   */
  async #play(sessionId, target) {
    if (!this.#media) return this.#unwired('play', sessionId);
    let result;
    try {
      result = await this.#media.execute({ sessionId, target });
    } catch (error) {
      return this.#threw('play', sessionId, error);
    }
    return this.#report('play', PLAY_RESULTS, result, sessionId, {
      requestedTarget: target,
      dispatchId: result?.dispatchId ?? null,
      target: result?.target ?? null,
    });
  }

  /**
   * One use-case result -> one panel answer. THE judgement both `print` and
   * `play` make, made once: which statuses may keep the use case's own
   * wording, and which must be rewritten because that wording tells a child
   * to SCAN — a scanner instruction on a keypad. A status neither table knows
   * is a failure with words, never a blank card, and it is logged, because a
   * new status in `IssueDocument`/`DispatchMedia` that nobody taught this file
   * about is a real gap and there is no other way to see it.
   */
  #report(action, table, result, sessionId, effect) {
    return reportUseCaseResult({ action, table, result, sessionId, effect, logger: this.#logger });
  }

  /**
   * A `launch:` unit's whole ask IS the dispatch. Same three steps
   * `ResolveScanAction#dispatchLaunch` takes — DoNow, then the
   * `launch_dispatched` event, then the honour-close — with a screen sentence
   * where that one prints a slip. The pending->approved half is NOT this
   * method's job: it happens out of band, in `DoNowSchoolBridge`.
   */
  async #launch({ sessionId, learnerId, launch }) {
    if (!launch?.surface) {
      this.#logger.warn?.('school.selfservice.launch.no-surface', { sessionId });
      return { outcome: 'failed', sentence: TELL_A_GROWN_UP, sessionId, effect: null };
    }
    if (!this.#donow) {
      this.#logger.warn?.('school.selfservice.launch.unwired', { sessionId, surface: launch.surface });
      return {
        outcome: 'failed',
        sentence: 'Ask a grown-up to set this up.',
        sessionId,
        effect: { decision: 'unwired', surface: launch.surface },
      };
    }

    const { surface, ...action } = launch;
    let result;
    try {
      result = await this.#donow.dispatch({
        surface, action, learnerId, requestedBy: 'school-panel', ref: sessionId,
      });
    } catch (error) {
      this.#logger.warn?.('school.selfservice.launch.donow-threw', {
        sessionId, surface, error: error?.message ?? String(error),
      });
      result = { decision: 'failed', message: 'Could not start that. Tell a grown-up.' };
    }

    const decision = result?.decision ?? 'failed';
    if (decision === 'dispatched') {
      // `approvalId` is always null on the immediate path (it is
      // `dispatchApproved`-only), written explicitly for parity with the
      // bridge's identical append on the pending-then-approved path.
      try {
        const { errors, event } = createEvent({
          type: 'launch_dispatched', at: this.#clock().toISOString(), sessionId, surface,
          decision, approvalId: result.approvalId ?? null,
        });
        if (errors.length) this.#logger.warn?.('school.selfservice.launch.event-invalid', { sessionId, errors });
        else await this.#sessions.appendEvent(sessionId, event);
        if (this.#close) await this.#close.execute({ sessionId, honorClose: true, announce: false }); // the slip already says "off you go"
      } catch (error) {
        // The child is already on their way to the garage; a bookkeeping
        // failure must not tell them they are not.
        this.#logger.warn?.('school.selfservice.launch.record-failed', {
          sessionId, surface, error: error?.message ?? String(error),
        });
      }
    }

    const outcome = LAUNCH_OUTCOMES[decision] ?? 'failed';
    if (decision !== 'dispatched') {
      this.#logNotDispatched('school.selfservice.launch.not-dispatched', result?.decision, outcome, {
        sessionId, surface, message: result?.message ?? null,
      });
    }
    return {
      outcome,
      // DoNow's wording, verbatim — it names the real surface via that
      // surface's own adapter label.
      sentence: result?.message || 'Could not start that. Ask a grown-up to set this up.',
      sessionId,
      effect: { decision, surface, approvalId: result?.approvalId ?? null },
    };
  }

  /**
   * A `program:` unit. There is no work session here — a program owns its own
   * record of what a child did — but there IS a question this file must not
   * get wrong: does the program open where the child is standing, or
   * somewhere else entirely?
   *
   * `school.yml`'s `programs:` entries build `SurfaceProgramLauncher`s
   * pointing at arbitrary DoNow surfaces. Answering `mount` for all of them
   * told a child tapping a `garage-fitness` program that the work was opening
   * on the screen in front of them, while nothing happened anywhere — a dead
   * end wearing the words of a success, which is worse than a plain refusal.
   *
   * So the launcher is asked STRUCTURALLY (`surface`, never `locationHint`'s
   * display prose):
   *
   *   - `'portal'`  -> mounted here. `data/household/screens/portal.yml` is the
   *                    only screen in the house that mounts School, and it is
   *                    this panel — so a Portal program really does open in
   *                    place, and mounting beats a DoNow round trip back to
   *                    the device the request came from.
   *   - anything else, or a launcher that declares no surface at all ->
   *                    `launch()`, which routes through DoNow exactly as
   *                    `ResolveScanAction#subjectNext`'s program branch does,
   *                    so occupancy and the pending-approval ladder apply
   *                    uniformly and the sentence names the REAL surface.
   *
   * The `null`/undeclared case dispatches on purpose: a truthful dispatch is
   * the fail-safe direction, and "it opens here" must never be assumed on a
   * launcher's behalf.
   *
   * A program with no launcher registered gets the house wording for an
   * unwired thing rather than a claim that it started.
   */
  async #program({ programId, unitId, corpusId = null, learnerId }) {
    const launcher = programId ? this.#launchers.get(programId) : null;
    if (!launcher || typeof launcher.launch !== 'function') {
      this.#logger.warn?.('school.selfservice.program.no-launcher', { programId, unitId });
      return {
        outcome: 'failed',
        sentence: 'Ask a grown-up to set this up.',
        effect: { programId, unitId },
      };
    }

    let surface = null;
    try {
      surface = launcher.surface ?? null;
    } catch (error) {
      // A launcher whose accessor throws has told us nothing, which means
      // "not known to be here" — dispatch.
      this.#logger.warn?.('school.selfservice.program.surface-failed', {
        programId, error: error?.message ?? String(error),
      });
    }

    if (surface === 'portal') {
      let target;
      try {
        target = typeof launcher.issueLaunchTarget === 'function'
          ? await launcher.issueLaunchTarget({ userId: learnerId, corpusId, programInstance: corpusId, unitId })
          : { kind: 'program', program: programId, corpusId };
      } catch (error) {
        this.#logger.warn?.('school.selfservice.program.grant-failed', {
          programId, learnerId, corpusId, error: error?.message ?? String(error),
        });
        return { outcome: 'failed', sentence: 'Ask a grown-up to set this up.', effect: null };
      }
      return {
        outcome: 'mount',
        sentence: 'Opening it here on the screen.',
        effect: { ...target, programId: target.program, unitId, learnerId },
      };
    }

    let result;
    try {
      result = await launcher.launch({ userId: learnerId, corpusId, programInstance: corpusId, unitId });
    } catch (error) {
      this.#logger.warn?.('school.selfservice.program.launch-threw', {
        programId, surface, error: error?.message ?? String(error),
      });
      result = { decision: 'failed', message: 'Could not start that. Ask a grown-up to set this up.' };
    }

    const rawDecision = result?.decision;
    const decision = rawDecision ?? 'failed';
    const outcome = LAUNCH_OUTCOMES[decision] ?? 'failed';
    if (decision !== 'dispatched') {
      // THE REASON is now on record. Before this, every non-dispatched
      // decision reached `school.selfservice.action.run` as bare
      // `outcome:"failed"` with nothing else anywhere — a launcher's clean,
      // correct refusal (a co-progress lock, an occupancy denial) was
      // indistinguishable in the logs from a launcher that threw (already
      // covered by `program.launch-threw`) or one that returned garbage.
      this.#logNotDispatched('school.selfservice.program.not-dispatched', rawDecision, outcome, {
        programId, unitId, surface, message: result?.message ?? null,
      });
    }
    return {
      outcome,
      // DoNow's own wording, verbatim — it names the real surface through
      // that surface's adapter label, which is why nothing here re-words it.
      sentence: result?.message || 'Could not start that. Ask a grown-up to set this up.',
      // Deliberately NOT `kind: 'program'`: an external-surface handoff is not
      // mounted on the panel. A successful dispatch closes the launch card;
      // the Piano kiosk owns the activity from that point forward.
      effect: { decision, surface, programId, unitId },
      ...(decision === 'dispatched' ? { transition: 'close' } : {}),
    };
  }

  /**
   * Bank work answered on the panel itself. Nothing is dispatched: the child
   * is already standing at the screen, so the DoNow `portal` hand-off the scan
   * path needs (a broadcast to whichever screen is listening) would be a
   * round trip to reach the device the request came from — and would pend or
   * deny against its own occupancy.
   *
   * The session is real by the time this returns, which is what the panel
   * mounts the quiz against. Task 8's obligation, stated in the design: the
   * mounted quiz must open its sitting through the SAME `SchoolService` path
   * the SPA's `start()` uses, or `PortalSurface.occupancy()` is blind to it
   * and DoNow will interrupt a child mid-quiz.
   */
  async #screen({ sessionId, learnerId, unit }) {
    this.#logger.info?.('school.selfservice.screen.mount-prepared', {
      sessionId, unitId: unit?.unitId ?? null, bank: unit?.bank ?? null,
    });
    return {
      outcome: 'mount',
      sentence: 'Answer it here on the screen.',
      sessionId,
      effect: {
        kind: 'bank',
        bankId: unit?.bank ?? null,
        unitId: unit?.unitId ?? null,
        learnerId,
      },
    };
  }

  /**
   * A launcher/DoNow decision that did not dispatch — logged so a clean
   * refusal (`denied`/`pending_approval`) is never indistinguishable in the
   * logs from a decision that is missing or that nothing in `LAUNCH_OUTCOMES`
   * recognises. `info`: the decision is a known shape, so a refusal here is
   * the system working as designed. `warn`: the launcher/DoNow returned a
   * shape nobody taught this file about — a contract defect, not an ordinary
   * "not now". Shared by `#program` and `#launch`, the two places a decision
   * outside `dispatched` can otherwise vanish into a bare `outcome:"failed"`.
   */
  #logNotDispatched(event, rawDecision, outcome, context) {
    const known = rawDecision !== undefined && rawDecision in LAUNCH_OUTCOMES;
    this.#logger[known ? 'info' : 'warn']?.(event, { ...context, decision: rawDecision, outcome });
  }

  #unwired(action, sessionId) {
    return unwiredAnswer({ action, sessionId, logger: this.#logger });
  }

  #threw(action, sessionId, error) {
    return threwAnswer({ action, sessionId, error, logger: this.#logger });
  }
}

export default RunSelfServiceAction;

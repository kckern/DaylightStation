import { useSchoolApi } from '../runtime/useSchoolApi.js';
/**
 * useReadingSession — the living-room reading screen's whole state machine,
 * driven by one WebSocket topic and four callbacks.
 *
 * Authority on behaviour: `__docs/reference/school/reading-sessions.md`. This
 * hook is the screen half of it — the backend owns who is at the reader and
 * which taps it claims; the screen owns the countdown, the pick, and the two
 * moments the backend cannot see: playback STARTING and playback ENDING.
 *
 * FOUR VIEWS, AND ONE THAT ONLY APPEARS ON THE LAST BOOK:
 *   idle        no session — the widget renders nothing and the screen's own
 *               menu is untouched
 *   open        PROMPT: avatar, name, today's count, recent books
 *   picking     CONFIRM: cover, title, a countdown you can change your mind in
 *   playing     READING: the Player owns the screen; this widget is out of it
 *   returning   completion is being saved; the launch face is not ready yet
 *   celebrating the read that met the target just landed
 *
 * ATTRIBUTION IS FROZEN AT PICK TIME AND NEVER RE-READ. `attributionRef` is
 * written once, when the countdown expires, and is what the completion POST
 * sends. Learner cards are refused after that point; the frozen identity is a
 * second guard against ever crediting a completion to the wrong child.
 *
 * ONE PICK IS ONE `pickId`. Minted at expiry, sent with the completion, and
 * the reading log dedups on it — so duplicate Player terminal notifications,
 * or a screen that remounts mid-book, credit one book rather than two.
 *
 * PLAYBACK-STARTED IS NOT COUNTDOWN-EXPIRED. They differ by however long the
 * content takes to load, and the gap between them is exactly the window in
 * which a stray tap misbehaves — so the backend is told about the FIRST FRAME,
 * from the media element itself, not about the timer running out.
 *
 * A COMPLETION IS PLAYER-SEMANTIC, NOT A DISMISSAL. Before a natural end advances
 * the queue or clears a single item, Player synchronously calls
 * `onPlaybackCompleted`; load failures, skips, back, and explicit clear do not.
 * Invariant 1: a read is credited only on completion, never on pick or play.
 *
 * ON DECK IS USER-SCOPED. In browsing mode a second book tapped mid-story goes
 * to the Player's queue, and the SESSION records whose it is (`on-deck`):
 * the current learner by default, re-scoped by a card tapped while it waits
 * (`on-deck-rescoped`), frozen the moment it takes the stage. When the first
 * story is credited the server advances into it (`on-deck-advanced`, and the
 * same pick in the read response), and this hook commits a FRESH attribution
 * for it — a new pickId, that child's id — and resets the once-only guards,
 * so the second story is credited to the child it was queued for rather than
 * finishing into a guard that had already fired.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useWebSocketSubscription } from "../../../../../frontend/src/hooks/useWebSocket.js";

import { readingLog } from "./readingLog.js";
import { readRecentlyTitle } from './readRecentlyTitle.js';

/** How long a child has to change their mind. Long enough to reach the shelf. */
export const DEFAULT_CONFIRM_MS = 6000;
/** How long "good reading!" stays up before the screen goes back to the prompt. */
/**
 * The two tiers of the closing ceremony.
 *
 * EVERY finished book is acknowledged, and the book that finishes the DAY is
 * celebrated. It used to be only the second: a child who read story 1 of 2
 * watched their story end and the screen drop straight back to the prompt with
 * nothing said, which reads as "that did not count" — the exact opposite of
 * what a session that just credited the read is trying to say.
 *
 * The short tier is a beat, not a screen: long enough to see the pip fill and
 * the cover land, short enough that a child who wants the next book is not made
 * to wait for a party.
 */
const BOOK_DONE_MS = 3200;
const CELEBRATE_MS = 9000;
/**
 * How long the room waits after the closing ceremony before turning itself off.
 *
 * Twenty seconds, and the number is argued rather than picked: the pick
 * screen's change-your-mind window is six, sized for "long enough to reach the
 * shelf", and a sibling crossing the room to scan their own card needs about
 * three times that. The thing being fixed is the two-minute idle timeout, which
 * left a finished child looking at "what do you want to read today?" and the TV
 * on in an empty room.
 */
const WIND_DOWN_MS = 20_000;
/** How long a refusal or a fault stays on screen. */
const NOTICE_MS = 7000;
/**
 * A refusal that offers other books stays up longer: the child has to walk to
 * the shelf and find one of the covers, and seven seconds is gone by then.
 */
const SUGGESTION_NOTICE_MS = 20000;
/** The most covers a refusal shows — the backend's own limit, held here too. */
const MAX_SUGGESTIONS = 3;
/** A cold kiosk can mount while the backend is still inside the wake call. */
const STARTING_HYDRATE_RETRY_MS = 1000;
/** Stop polling eventually; websocket replay remains available after this. */
const HYDRATE_RECOVERY_BUDGET_MS = 120_000;

/**
 * How often an adoption that may wait for its story (`adopt.awaitPlaybackMs`,
 * the orphan path) asks the playback source again. The story is loading on
 * this very screen, so a second is plenty.
 */
const ADOPTION_PLAYBACK_POLL_MS = 1000;

/**
 * How long a HIDDEN page holds a card-path adoption (which sends no
 * `awaitPlaybackMs`) waiting to become visible: the server's own card-path
 * ACK budget, 2 x 8 s. Past it the page lets the adoption go unanswered.
 */
const ADOPTION_HIDDEN_WAIT_MS = 16_000;

/**
 * A page nobody can see must never answer an adoption. On 2026-12-01 a
 * background desktop tab registered as the living-room TV heard every
 * presentation; answering, it could take the child's story onto a screen in
 * another room or decline it before the TV proved it.
 */
const pageHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';

/** Views in which this panel is visibly showing the session to the room. */
const ACKABLE_VIEWS = new Set(['open', 'winding-down']);

export const readingTopic = (location) => `reading:${location}`;

/** One id per PICK, not per play attempt — see the header. */
function mintPickId() {
  try {
    if (globalThis.crypto?.randomUUID) return `pick_${globalThis.crypto.randomUUID()}`;
  } catch { /* fall through to the arithmetic one */ }
  return `pick_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * A countdown on requestAnimationFrame rather than a fresh `setInterval`: this
 * draws a bar that a four-year-old watches shrink, and a 250 ms interval
 * visibly steps. It exposes `confirmRemainingMs` — the same shape
 * `LaunchCard.jsx` already reads for its print-confirm clock — and fires
 * `onExpire` exactly once, however many frames land on zero.
 *
 * `deadline` is an absolute epoch ms, so a frame the browser skipped (a
 * backgrounded WebView, a thermal stall on the Shield) cannot make the
 * countdown run long: the next frame to arrive reads the real remaining time.
 */
function useConfirmCountdown(deadline, onExpire) {
  const [remaining, setRemaining] = useState(null);
  const expireRef = useRef(onExpire);
  expireRef.current = onExpire;

  useEffect(() => {
    if (!deadline) {
      setRemaining(null);
      return undefined;
    }
    let frame = 0;
    let done = false;
    const tick = () => {
      if (done) return;
      const left = Math.max(0, deadline - Date.now());
      setRemaining(left);
      if (left > 0) {
        frame = requestAnimationFrame(tick);
        return;
      }
      done = true;
      expireRef.current?.();
    };
    tick();
    return () => {
      done = true;
      if (frame) cancelAnimationFrame(frame);
    };
  }, [deadline]);

  return remaining;
}

/**
 * @param {object} opts
 * @param {string} opts.location - the trigger location this screen belongs to
 *   (`livingroom`). One topic per reader, so a screen hears its own room only.
 * @param {number} [opts.confirmMs] - the change-your-mind window.
 * @param {(pick: object) => void} [opts.onPlay] - hand the committed pick to
 *   whoever mounts the player. Called ONCE per pick, at expiry.
 * @param {(tone: 'success'|'warn'|'error') => void} [opts.onCue] - the audible
 *   half of each acknowledgement. Optional: the screen must be legible without it.
 * @param {boolean} [opts.presentationObscured] - true while a fullscreen
 *   overlay covers the launch card; a covered face must never be ACKed.
 * @param {(bookContentId: string) => Promise<object>} [opts.resolveAdoption] -
 *   prove the running story is this book (`resolveAdoptablePlayback`). Absent
 *   means this screen cannot prove anything, and every adoption is declined.
 */
export function useReadingSession({
  location = 'livingroom',
  confirmMs = DEFAULT_CONFIRM_MS,
  onPlay = null,
  onCue = null,
  presentationObscured = false,
  resolveAdoption = null,
} = {}) {
  const schoolApi = useSchoolApi();
  const [view, setView] = useState('idle');
  const [learner, setLearner] = useState(null);      // { id, name }
  const [summary, setSummary] = useState(null);      // count/target/recent
  const [pick, setPick] = useState(null);            // { contentId, title, image, learner? }
  const [onDeck, setOnDeck] = useState(null);        // { contentId, title, image, pickId, learnerId, learnerName }
  const [notice, setNotice] = useState(null);        // { tone, title, detail }
  const [deadline, setDeadline] = useState(null);
  const [windDownSeconds, setWindDownSeconds] = useState(null);
  const [windDownFailed, setWindDownFailed] = useState(false);
  // How long the BACKEND gives a child at the prompt before its idle sweep
  // closes the session, published with every `session-open`. Null until a
  // session says so: a screen that does not know the window must not draw one.
  // Never a constant mirrored here — mirrored, it drifts the first time the
  // sweep is tuned and the screen starts lying about how long a child has.
  const [idleTimeoutMs, setIdleTimeoutMs] = useState(null);
  const [presentation, setPresentation] = useState(null);

  // Refs mirror what the async paths need to read WITHOUT re-subscribing or
  // going stale inside a closure that outlives its render.
  const pickRef = useRef(null);
  const onDeckRef = useRef(null);
  const learnerRef = useRef(null);
  // `handle` reads the CURRENT view without DEPENDING on it — a dependency
  // would re-subscribe the socket every time the view changed.
  const viewRef = useRef(view);
  viewRef.current = view;
  const attributionRef = useRef(null);
  const endedRef = useRef(false);
  const startedRef = useRef(false);
  const lastProgressAt = useRef(0);
  const onPlayRef = useRef(onPlay);
  onPlayRef.current = onPlay;
  const resolveAdoptionRef = useRef(resolveAdoption);
  resolveAdoptionRef.current = resolveAdoption;
  // Adoption presentations already taken up. The same one can arrive twice —
  // over the socket and again from the hydrate snapshot of a page that has
  // just loaded — and a second pass would mount the story a second time.
  const adoptedPresentationsRef = useRef(new Set());
  // Sessions this screen DECLINED to adopt. The server's close of each echoes
  // back as `session-close`, and resetting on it would wipe the notice that
  // tells the child why nothing happened (review I2).
  const declinedAdoptionSessionsRef = useRef(new Set());
  // Sessions whose adoption is waiting for its story to start. A
  // `session-close` for one stops the wait: the server gave up on it.
  const waitingAdoptionSessionsRef = useRef(new Set());
  const onCueRef = useRef(onCue);
  onCueRef.current = onCue;
  const noticeTimer = useRef(null);
  const celebrateTimer = useRef(null);
  const presentationRef = useRef(null);
  const versionRef = useRef({ serverEpoch: null, revision: 0 });
  const ackedPresentationRef = useRef(null);
  const ackInFlightRef = useRef(null);
  const mounted = useRef(true);

  useEffect(() => () => {
    mounted.current = false;
    clearTimeout(noticeTimer.current);
    clearTimeout(celebrateTimer.current);
  }, []);

  const cue = useCallback((tone) => {
    try { onCueRef.current?.(tone); } catch { /* a cue is never worth the screen */ }
  }, []);

  const say = useCallback((next) => {
    clearTimeout(noticeTimer.current);
    setNotice(next);
    if (!next) return;
    noticeTimer.current = setTimeout(() => {
      if (mounted.current) setNotice(null);
    }, next.suggestions?.length ? SUGGESTION_NOTICE_MS : NOTICE_MS);
  }, []);

  const rememberPresentation = useCallback((payload) => {
    if (!payload?.sessionId || !payload?.learnerId) return false;
    const revision = Number(payload.revision);
    const serverEpoch = payload.serverEpoch ?? null;
    const last = versionRef.current;
    if (serverEpoch && last.serverEpoch === serverEpoch
      && Number.isFinite(revision) && revision < last.revision) {
      readingLog.warn('presentation-stale', {
        learnerId: payload.learnerId, revision, currentRevision: last.revision,
      });
      return false;
    }
    if (serverEpoch) {
      versionRef.current = {
        serverEpoch,
        revision: Number.isFinite(revision) ? revision : 0,
      };
    }
    const next = {
      location: payload.location ?? location,
      learnerId: payload.learnerId,
      sessionId: payload.sessionId,
      presentationId: payload.presentationId ?? null,
      revision: Number.isFinite(revision) ? revision : null,
      serverEpoch,
      reason: payload.reason ?? 'replay',
    };
    presentationRef.current = next;
    setPresentation(next);
    return true;
  }, [location]);

  // This is the visibility proof. Receiving a websocket message is not proof
  // that React committed it, and committing under Player/screensaver is not
  // proof that the child can see it. Wait through two paint opportunities only
  // while the unobscured launch card is the rendered view.
  useEffect(() => {
    // `winding-down` counts as a rendered face. The ACK is what tells the
    // server this panel is showing the session, and `beginSwitch` refuses a
    // sibling's card while it is unacknowledged — so gating this on 'open'
    // alone would have left every switch refused for the whole wind-down.
    if (!ACKABLE_VIEWS.has(view) || presentationObscured || !presentation) return undefined;
    const key = presentation.presentationId ?? `legacy:${presentation.sessionId}`;
    if (ackedPresentationRef.current === key || ackInFlightRef.current === key) return undefined;
    let firstFrame = 0;
    let secondFrame = 0;
    let cancelled = false;
    firstFrame = requestAnimationFrame(() => {
      secondFrame = requestAnimationFrame(async () => {
        if (cancelled || presentationRef.current !== presentation || !ACKABLE_VIEWS.has(viewRef.current)) return;
        ackInFlightRef.current = key;
        const body = presentation.presentationId
          ? {
              location: presentation.location,
              sessionId: presentation.sessionId,
              presentationId: presentation.presentationId,
              learnerId: presentation.learnerId,
              revision: presentation.revision,
              serverEpoch: presentation.serverEpoch,
            }
          : { location: presentation.location, sessionId: presentation.sessionId };
        const result = await schoolApi.acknowledgeReadingSession(body).catch?.(() => null);
        if (!cancelled && result?.ok) ackedPresentationRef.current = key;
        if (ackInFlightRef.current === key) ackInFlightRef.current = null;
        readingLog.session(result?.ok ? 'presentation-acknowledged' : 'presentation-ack-failed', {
          learnerId: presentation.learnerId,
          sessionId: presentation.sessionId,
          presentationId: presentation.presentationId,
          status: result?.status ?? 0,
        });
      });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(firstFrame);
      cancelAnimationFrame(secondFrame);
    };
  }, [presentation, presentationObscured, view, schoolApi]);

  /** Today's count, the target, and their recent reads. Never throws. */
  const loadSummary = useCallback(async (learnerId) => {
    if (!learnerId) return null;
    const res = await schoolApi.readingSummary(learnerId);
    if (!res.ok || !res.data) {
      readingLog.warn('summary-failed', { learnerId, status: res.status });
      return null;
    }
    if (!mounted.current) return res.data;
    setSummary(res.data);
    if (res.data.displayName) {
      setLearner((prev) => (prev?.id === learnerId ? { ...prev, name: res.data.displayName } : prev));
    }
    readingLog.screen('summary-loaded', {
      learnerId, count: res.data.count, target: res.data.target, error: res.data.error,
    });
    return res.data;
  }, [schoolApi]);

  /** The cover and the title, so the confirm screen shows the BOOK, not an id. */
  const loadBook = useCallback(async (contentId) => {
    if (!contentId) return;
    try {
      const r = await fetch(`/api/v1/info/${encodeURIComponent(contentId)}`, { credentials: 'same-origin' });
      const data = r.ok ? await r.json() : null;
      if (!data || !mounted.current) return;
      // The pick may already have been swapped or committed — only decorate the
      // one this answer is actually about.
      if (pickRef.current?.contentId !== contentId) return;
      const decorated = {
        ...pickRef.current,
        title: data.title ?? null,
        image: data.image ?? data.thumbnail ?? data.imageUrl ?? null,
      };
      pickRef.current = decorated;
      setPick(decorated);
      // A title that lands AFTER the countdown expired still belongs on the
      // read: the reading log's row is what a parent reads back.
      if (attributionRef.current?.contentId === contentId && !attributionRef.current.title) {
        attributionRef.current = { ...attributionRef.current, title: decorated.title };
      }
      readingLog.screen('book-metadata', { contentId, title: decorated.title });
    } catch (err) {
      readingLog.warn('book-metadata-failed', { contentId, error: err?.message ?? String(err) });
    }
  }, []);

  /** Cover, title and the child's name for the on-deck card. Best effort. */
  const decorateOnDeck = useCallback(async (scope) => {
    if (!scope?.contentId) return;
    const applies = () => onDeckRef.current?.pickId === scope.pickId;
    try {
      const r = await fetch(`/api/v1/info/${encodeURIComponent(scope.contentId)}`, { credentials: 'same-origin' });
      const data = r.ok ? await r.json() : null;
      if (applies() && data) {
        const decorated = { ...onDeckRef.current, title: data.title ?? onDeckRef.current.title ?? null, image: data.image ?? data.thumb ?? null };
        onDeckRef.current = decorated;
        setOnDeck(decorated);
      }
    } catch (err) {
      readingLog.warn('on-deck-metadata-failed', { contentId: scope.contentId, error: err?.message ?? String(err) });
    }
    if (scope.learnerId && !scope.learnerName) {
      const res = await schoolApi.readingSummary(scope.learnerId).catch(() => null);
      if (applies() && res?.ok && res.data?.displayName) {
        const named = { ...onDeckRef.current, learnerName: res.data.displayName };
        onDeckRef.current = named;
        setOnDeck(named);
      }
    }
  }, [schoolApi]);

  /**
   * The waiting book takes the stage. A FRESH attribution — that child's id,
   * the queue's own pickId — and the once-only guards reset, so the Player's
   * next first-frame and natural-end report and credit THIS story. Idempotent
   * on pickId: the same pick arrives twice, by broadcast and by the read
   * response, and must commit once.
   */
  const commitNext = useCallback((next) => {
    if (!next?.contentId || !next.pickId) return;
    if (attributionRef.current?.pickId === next.pickId) return;
    const queued = onDeckRef.current?.pickId === next.pickId ? onDeckRef.current : null;
    const learnerName = queued?.learnerName ?? (next.learnerId === learnerRef.current?.id ? learnerRef.current?.name ?? null : null);
    const attribution = {
      learnerId: next.learnerId ?? null,
      contentId: next.contentId,
      title: queued?.title ?? next.title ?? null,
      pickId: next.pickId,
      sessionId: next.sessionId ?? attributionRef.current?.sessionId ?? null,
      studyDay: next.studyDay ?? attributionRef.current?.studyDay ?? null,
      location,
    };
    attributionRef.current = attribution;
    endedRef.current = false;
    startedRef.current = false;
    onDeckRef.current = null;
    setOnDeck(null);
    const shown = {
      contentId: next.contentId, title: attribution.title, image: queued?.image ?? null, pickId: next.pickId,
      learner: { id: next.learnerId ?? null, name: learnerName },
    };
    pickRef.current = shown;
    setPick(shown);
    clearTimeout(celebrateTimer.current);
    setView('playing');
    readingLog.pick('on-deck-committed', {
      learnerId: attribution.learnerId, contentId: attribution.contentId, pickId: attribution.pickId,
      attributable: Boolean(attribution.learnerId), sessionLearnerId: learnerRef.current?.id ?? null,
    });
    if (next.learnerId) loadSummary(next.learnerId);
  }, [loadSummary, location]);

  /**
   * The countdown ran out: commit the pick. This is where attribution and the
   * `pickId` are frozen — everything downstream reads them, nothing rewrites them.
   */
  const commitPick = useCallback(() => {
    const current = pickRef.current;
    const who = learnerRef.current;
    if (!current?.contentId) return;
    const attribution = {
      learnerId: who?.id ?? null,
      contentId: current.contentId,
      title: current.title ?? null,
      // The interceptor minted this at claim time. Falling back only preserves
      // compatibility with an older backend during a rolling restart.
      pickId: current.pickId ?? mintPickId(),
      sessionId: current.sessionId ?? null,
      studyDay: current.studyDay ?? null,
      location,
    };
    attributionRef.current = attribution;
    endedRef.current = false;
    startedRef.current = false;
    onDeckRef.current = null;
    setOnDeck(null);
    setDeadline(null);
    setView('playing');
    // `attributable` is EXPLICIT because a null `learnerId` serialises as an
    // ABSENT field in the log store, and an absent field is invisible to the
    // query you would write looking for this. A boolean that is present and
    // `false` is greppable; a missing key is not. This is the moment
    // attribution is frozen forever, so it is the moment worth being loud at.
    readingLog.pick('countdown-expired', {
      learnerId: attribution.learnerId, contentId: attribution.contentId, pickId: attribution.pickId,
      attributable: Boolean(attribution.learnerId),
    });
    if (!attribution.learnerId) {
      readingLog.error('committed-unattributable', {
        contentId: attribution.contentId, pickId: attribution.pickId,
        consequence: 'story will play and the read will be rejected at completion',
      });
    }
    try {
      onPlayRef.current?.({ ...attribution, image: current.image ?? null });
    } catch (err) {
      readingLog.error('play-dispatch-failed', { contentId: attribution.contentId, error: err?.message ?? String(err) });
      say({ tone: 'error', title: "That one didn't work", detail: 'Try another book.' });
      setView('open');
    }
  }, [location, say]);

  const confirmRemainingMs = useConfirmCountdown(deadline, commitPick);

  /** The first frame. The backend cannot see it, and D5 depends on knowing. */
  const notePlaybackStarted = useCallback(async () => {
    if (startedRef.current) return;
    const attribution = attributionRef.current;
    if (!attribution) return;
    startedRef.current = true;
    readingLog.playback('playback-started', {
      learnerId: attribution.learnerId, contentId: attribution.contentId, pickId: attribution.pickId,
    });
    const res = await schoolApi.readingPlaying({
      location: attribution.location,
      learnerId: attribution.learnerId,
      contentId: attribution.contentId,
      pickId: attribution.pickId,
    });
    if (!res.ok) {
      // The story is playing either way. What is lost is the session's ability
      // to refuse a second book mid-story — worth a log line, not a banner at a
      // child who is listening to a book.
      readingLog.warn('playing-report-failed', { status: res.status, pickId: attribution.pickId });
    }
  }, [schoolApi]);

  /** The story finished. The ONLY moment a read is credited. */
  const notePlaybackCompleted = useCallback(async () => {
    if (endedRef.current) return;
    const attribution = attributionRef.current;
    if (!attribution) return;
    endedRef.current = true;
    readingLog.playback('playback-completed', {
      learnerId: attribution.learnerId, contentId: attribution.contentId, pickId: attribution.pickId,
    });
    setView('returning');
    let res = await schoolApi.readingRead({
      learnerId: attribution.learnerId,
      contentId: attribution.contentId,
      title: attribution.title,
      location: attribution.location,
      pickId: attribution.pickId,
      sessionId: attribution.sessionId,
    });
    if (!res.ok) {
      // A network loss leaves the outcome ambiguous: the server may have
      // appended before its response disappeared. Retry once, then ask the
      // idempotency key rather than risking a second visible celebration.
      const retry = res.status === 0 ? await schoolApi.readingRead({
        learnerId: attribution.learnerId, contentId: attribution.contentId, title: attribution.title,
        location: attribution.location, pickId: attribution.pickId, sessionId: attribution.sessionId,
      }) : res;
      if (retry.ok) res = retry;
      const status = attribution.studyDay
        ? await schoolApi.readingReadStatus({ learnerId: attribution.learnerId, studyDay: attribution.studyDay, pickId: attribution.pickId })
        : null;
      if (!res.ok && status?.ok && status.data?.recorded) res = { ok: true, status: 200, data: status.data };
    }
    if (!res.ok) {
      // §9: never claim a read that was not recorded. The child heard the
      // story, so this is not their failure — but the screen must not show a
      // count that did not move as though it had.
      readingLog.error('record-failed', { status: res.status, pickId: attribution.pickId });
      cue('error');
      say({ tone: 'error', title: 'Your reading didn’t save', detail: 'Ask a grown-up to record the story.' });
      setView('open');
      return;
    }
    if (res.data?.presentation) rememberPresentation({
      location: attribution.location,
      ...res.data.presentation,
    });
    const fresh = await loadSummary(attribution.learnerId);
    if (!mounted.current) return;
    // A BOOK WAS WAITING. The Player has already advanced into it; the read
    // that just landed stays credited to its own child, and the next story
    // is committed to the child it was queued for. No ceremony between them —
    // the rail's pip filling is the acknowledgement, and the next story is
    // already playing over anything this screen could show.
    if (res.data?.next?.pickId) {
      cue('success');
      commitNext(res.data.next);
      return;
    }
    // BOTH TIERS HANG OFF THE SAME SUCCESSFUL READ, so invariant 1 holds — a
    // read is credited only from Player's semantic natural-end callback, and
    // the ceremony is downstream of that credit, never a second source of it.
    const dayDone = fresh?.doneToday === true;
    cue('success');
    setView(dayDone ? 'celebrating' : 'book-done');
    clearTimeout(celebrateTimer.current);
    celebrateTimer.current = setTimeout(() => {
      if (!mounted.current) return;
      // A DAY THAT IS DONE DOES NOT GO BACK TO THE SHELF. It used to: both
      // branches landed on 'open', so a finished child was returned to "what do
      // you want to read today?" and the room stayed lit until a two-minute
      // idle timer noticed. Winding down is its own view, and it is cancellable
      // — a child who wants a third book only has to touch the screen.
      setView(dayDone ? 'winding-down' : 'open');
    }, dayDone ? CELEBRATE_MS : BOOK_DONE_MS);
  }, [commitNext, cue, loadSummary, rememberPresentation, say, schoolApi]);

  /**
   * THE ROOM WINDS DOWN. Twenty seconds after the closing ceremony, unless
   * somebody says otherwise.
   *
   * Cancelling is not a special case: every way of saying "I am still here"
   * already moves `view` off `winding-down` — a book tapped, a sibling's card,
   * a session event — so this effect simply stops when the view changes. There
   * is no separate cancel path to keep in sync with the ones that exist.
   *
   * The END is the server's to perform: `endReadingSession` closes the session
   * and applies the reader's own declared end policy, which is the same path
   * the idle sweep uses. This panel never turns a TV off itself.
   */
  useEffect(() => {
    if (view !== 'winding-down') return undefined;
    let cancelled = false;
    setWindDownFailed(false);
    const deadlineAt = Date.now() + WIND_DOWN_MS;
    const updateTime = () => setWindDownSeconds(Math.ceil(Math.max(0, deadlineAt - Date.now()) / 1000));
    updateTime();
    const clock = setInterval(updateTime, 1000);
    const timer = setTimeout(() => {
      clearInterval(clock);
      if (!mounted.current) return;
      setWindDownSeconds(0);
      schoolApi.endReadingSession({ location, reason: 'day-done' })
        .then((res) => {
          if (res.ok) readingLog.session('wind-down-ended', { location });
          else {
            readingLog.warn('wind-down-end-failed', { location, status: res.status });
            if (!cancelled) setWindDownFailed(true);
          }
        })
        .catch((error) => {
          readingLog.warn('wind-down-end-failed', { location, error: error?.message });
          if (!cancelled) setWindDownFailed(true);
        });
    }, WIND_DOWN_MS);
    return () => {
      cancelled = true;
      clearInterval(clock);
      clearTimeout(timer);
    };
  }, [view, location, schoolApi]);

  const notePlaybackProgress = useCallback((media) => {
    const attribution = attributionRef.current;
    if (!attribution?.sessionId || !attribution.pickId || !media) return;
    const now = Date.now();
    if (now - lastProgressAt.current < 5000) return;
    lastProgressAt.current = now;
    schoolApi.readingProgress({
      location: attribution.location, sessionId: attribution.sessionId, pickId: attribution.pickId,
      positionSec: media.currentTime, durationSec: media.duration, paused: media.paused,
    }).catch?.(() => {});
  }, [schoolApi]);

  /**
   * The Player went away. If its natural-end callback never arrived, the story
   * did not finish — a load failure, a bail, a grown-up pressing back. Nothing
   * is credited, and the child lands back at the prompt rather than a dead screen.
   */
  const notePlaybackDismissed = useCallback(() => {
    if (endedRef.current) return;
    const attribution = attributionRef.current;
    readingLog.playback('playback-abandoned', {
      contentId: attribution?.contentId ?? null, pickId: attribution?.pickId ?? null,
    });
    setView((prev) => (prev === 'playing' ? (learnerRef.current ? 'open' : 'idle') : prev));
  }, []);

  /**
   * THE CHILD'S BOOK IS ALREADY PLAYING (2026-09-30). The server asks this
   * screen to adopt it instead of painting a launch card over it. Prove it,
   * ACK the exact presentation, and only then take the story over — nothing on
   * screen moves until the server has committed the pick, so a failed ACK
   * leaves the running story exactly where it was.
   */
  const adopt = useCallback(async (payload) => {
    const presentation = { ...payload, location: payload.location ?? location };
    const prove = () => Promise.resolve(resolveAdoptionRef.current?.(payload.adopt.contentId)).catch(() => null);
    let proof = await prove();
    if (!mounted.current) return;
    // THE ORPHAN PATH (2026-12-01) asks before the story has started: the book
    // was dispatched a moment ago and a cold TV is still loading it. Keep
    // asking until it is provable or the window the server allowed runs out.
    // The card path sends no window and declines at once, as it always has.
    const awaitMs = Number(payload.adopt?.awaitPlaybackMs);
    const mayAwaitPlayback = Boolean(resolveAdoptionRef.current) && Number.isFinite(awaitMs) && awaitMs > 0;
    // A hidden page waits too — for visibility, not for the story — and answers
    // nothing while it waits.
    const windowMs = mayAwaitPlayback ? awaitMs : ADOPTION_HIDDEN_WAIT_MS;
    const mustWait = () => pageHidden() || (!proof?.ok && mayAwaitPlayback);
    if (mustWait()) {
      const startedAt = Date.now();
      waitingAdoptionSessionsRef.current.add(payload.sessionId);
      readingLog.session('adoption-awaiting-playback', {
        learnerId: payload.learnerId, presentationId: payload.presentationId,
        reason: proof?.ok ? null : (proof?.reason ?? 'no-owner'), awaitPlaybackMs: windowMs, hidden: pageHidden(),
      });
      while (mustWait() && Date.now() - startedAt < windowMs) {
        await new Promise((resolve) => { setTimeout(resolve, ADOPTION_PLAYBACK_POLL_MS); });
        if (!mounted.current) return;
        if (!waitingAdoptionSessionsRef.current.has(payload.sessionId)) {
          readingLog.session('adoption-wait-cancelled', { learnerId: payload.learnerId, presentationId: payload.presentationId });
          return;
        }
        proof = await prove();
        if (!mounted.current) return;
      }
      waitingAdoptionSessionsRef.current.delete(payload.sessionId);
      if (pageHidden()) {
        // Neither ACK nor decline: the screen in the room may still answer.
        readingLog.warn('adoption-ignored-hidden', {
          learnerId: payload.learnerId, presentationId: payload.presentationId,
          waitedMs: Date.now() - startedAt, provable: Boolean(proof?.ok),
        });
        return;
      }
      readingLog.session(proof?.ok ? 'adoption-playback-proved' : 'adoption-wait-expired', {
        learnerId: payload.learnerId, presentationId: payload.presentationId,
        waitedMs: Date.now() - startedAt, reason: proof?.ok ? null : (proof?.reason ?? 'no-owner'),
      });
    }
    if (!proof?.ok) {
      const reason = proof?.reason ?? 'no-owner';
      readingLog.session('adoption-declined', { learnerId: payload.learnerId, presentationId: payload.presentationId, reason });
      declinedAdoptionSessionsRef.current.add(payload.sessionId);
      schoolApi.declineReadingAdoption({ location: presentation.location, presentationId: payload.presentationId, reason })
        .catch?.(() => {});
      cue('warn');
      // Only a real mismatch means something ELSE is playing. No owner, a
      // story that already stopped, or a lookup nobody could make all mean
      // the room is the child's to ask for again (review M3).
      say(reason === 'content-mismatch'
        ? { tone: 'warn', title: 'Something else is playing', detail: 'We can read when this is finished.' }
        : { tone: 'warn', title: 'Tap your card again', detail: "Let's pick your book." });
      return;
    }
    const ack = await schoolApi.acknowledgeReadingSession({
      location: presentation.location, sessionId: payload.sessionId, presentationId: payload.presentationId,
      learnerId: payload.learnerId, revision: Number(payload.revision), serverEpoch: payload.serverEpoch,
    }).catch?.(() => null);
    if (!mounted.current) return;
    if (!ack?.ok) {
      readingLog.warn('adoption-ack-failed', { presentationId: payload.presentationId, status: ack?.status ?? 0 });
      return;
    }
    ackedPresentationRef.current = payload.presentationId;
    const who = { id: payload.learnerId, name: null };
    learnerRef.current = who;
    setLearner(who);
    const attribution = {
      learnerId: payload.learnerId, contentId: payload.adopt.contentId, title: null,
      pickId: payload.adopt.pickId, sessionId: payload.sessionId,
      studyDay: payload.adopt.studyDay ?? null, location: presentation.location,
    };
    attributionRef.current = attribution;
    endedRef.current = false;
    startedRef.current = false;
    const shown = { contentId: attribution.contentId, title: null, image: null, pickId: attribution.pickId, sessionId: attribution.sessionId, studyDay: attribution.studyDay };
    pickRef.current = shown;
    setPick(shown);
    setDeadline(null);
    setView('playing');
    readingLog.pick('adopted', {
      learnerId: attribution.learnerId, contentId: attribution.contentId, pickId: attribution.pickId,
      positionSec: proof.positionSec, trackContentId: proof.trackContentId,
    });
    try {
      onPlayRef.current?.({ ...attribution, image: null, play: proof.play, adopted: true, positionSec: proof.positionSec });
    } catch (err) {
      readingLog.error('play-dispatch-failed', { contentId: attribution.contentId, error: err?.message ?? String(err) });
    }
    loadSummary(attribution.learnerId);
    loadBook(attribution.contentId);
  }, [cue, loadBook, loadSummary, location, say, schoolApi]);

  const handle = useCallback((payload) => {
    switch (payload?.event) {
      case 'session-present': {
        if (payload.reason === 'adopt' && payload.adopt?.contentId) {
          if (adoptedPresentationsRef.current.has(payload.presentationId)) return;
          if (!rememberPresentation(payload)) return;
          adoptedPresentationsRef.current.add(payload.presentationId);
          // An adoption is a claim on the story, not a face to paint — the
          // visibility-ACK effect must not also ACK it from the shelf.
          adopt(payload);
          return;
        }
        if (!rememberPresentation(payload)) return;
        const who = { id: payload.learnerId, name: null };
        learnerRef.current = who;
        setLearner(who);
        setSummary(null);
        say(null);
        // A return can arrive while Player or the completion ceremony still
        // owns the screen. Remember it now, but only the completion path may
        // reveal the launch card; the visibility effect will wait for that.
        if (payload.reason === 'return' && ['playing', 'returning', 'celebrating'].includes(viewRef.current)) return;
        pickRef.current = null;
        setPick(null);
        setDeadline(null);
        setView('open');
        loadSummary(payload.learnerId);
        readingLog.session('session-present', {
          learnerId: payload.learnerId,
          location: payload.location ?? location,
          presentationId: payload.presentationId ?? null,
          reason: payload.reason ?? null,
        });
        return;
      }
      case 'session-open': {
        // The commit of an adoption this screen is taking up — its own ACK
        // echoes back as `session-open` with state `confirm`, and that frame
        // usually lands BEFORE the ACK's HTTP response (review I3). Keyed on
        // the adoption, not the view: resetting to the shelf here would flash
        // the launch card and dismiss the story before the stage exists.
        if (payload.presentationId && adoptedPresentationsRef.current.has(payload.presentationId)) {
          if (payload.sessionId) rememberPresentation(payload);
          return;
        }
        if (payload.sessionId && !rememberPresentation(payload)) return;
        const who = { id: payload.learnerId, name: null };
        learnerRef.current = who;
        setLearner(who);
        setSummary(null);
        say(null);
        loadSummary(payload.learnerId);
        // A committed session-open is initial/prompt/reconnect — and, since
        // 2026-09-11, a REOPEN: a book card tapped within seconds of an idle
        // teardown reopens the session it belongs to (`ReadingSessionInterceptor`
        // `#reopenIfJustClosed`), so a session-open can now be produced by a
        // BOOK tap and arrives immediately before that book's `book-selected`.
        // Resetting pick/deadline here is what makes that order safe. Card taps
        // still cannot produce one during confirmation or playback.
        pickRef.current = null;
        setPick(null);
        setDeadline(null);
        // A number or nothing — `0`, a string, or a missing field all mean
        // "this screen cannot say", and the slot then draws no clock.
        setIdleTimeoutMs(Number.isFinite(payload.idleTimeoutMs) && payload.idleTimeoutMs > 0
          ? payload.idleTimeoutMs
          : null);
        setView('open');
        readingLog.session('session-open', { learnerId: payload.learnerId, location: payload.location ?? location });
        return;
      }
      case 'session-close': {
        readingLog.session('session-close', { learnerId: payload.learnerId ?? null, reason: payload.reason ?? null });
        if (payload.sessionId) waitingAdoptionSessionsRef.current.delete(payload.sessionId);
        // The close of an adoption this screen declined: nothing was ever on
        // screen for it, and the notice explaining why must stay up.
        if (payload.sessionId && declinedAdoptionSessionsRef.current.has(payload.sessionId)) return;
        // The story outlives the session — and so does the ceremony that credits
        // it. A close arriving mid-ceremony used to drop straight to `idle` and
        // eat the one moment that tells a child the reading counted.
        if (viewRef.current === 'playing') return;
        if (viewRef.current === 'book-done' || viewRef.current === 'celebrating') return;
        learnerRef.current = null;
        pickRef.current = null;
        setLearner(null);
        setSummary(null);
        setPick(null);
        onDeckRef.current = null;
        setOnDeck(null);
        setDeadline(null);
        // The window belonged to the session that just ended. The card flow
        // always lands back on a `session-open` (a presentation ACK commits to
        // one), so the next prompt gets the live number rather than this one.
        setIdleTimeoutMs(null);
        say(null);
        setView('idle');
        return;
      }
      case 'book-selected': {
        const contentId = payload.contentId ?? null;
        if (!contentId) return;
        // THE LOUDEST SIGNAL THIS FEATURE HAS. A book arrived for a session
        // this screen never learned about. Snapshot hydration and rendered
        // presentation ACKs should make that impossible, but everything
        // downstream can still appear to work while attribution freezes null
        // and the read is lost. On 2026-08-28 that happened in the field and
        // the only trace was an ABSENT field on two info lines.
        //
        // The payload carries the authoritative learner — the interceptor reads
        // it straight off the session — so this also records the id we could
        // have used, which is what makes the gap self-evident in the log store.
        if (payload.learnerId && !learnerRef.current?.id) {
          const who = { id: payload.learnerId, name: null };
          learnerRef.current = who;
          setLearner(who);
          loadSummary(who.id);
        }
        if (!learnerRef.current?.id) {
          readingLog.error('pick-without-session', {
            contentId,
            payloadLearnerId: payload.learnerId ?? null,
            view: viewRef.current,
            consequence: 'attribution will be null; the read cannot be recorded',
          });
        }
        const previous = pickRef.current;
        const samePick = previous?.contentId === contentId && viewRef.current === 'picking';
        const next = samePick ? previous : { contentId, title: null, image: null, pickId: payload.pickId ?? null, sessionId: payload.sessionId ?? null, studyDay: payload.studyDay ?? null };
        pickRef.current = next;
        setPick(next);
        setView('picking');
        say(null);
        if (samePick) {
          // D10: the same book tapped twice is certainty, not indecision.
          // Confirm now and skip the rest of the countdown.
          readingLog.pick('confirmed-early', { contentId });
          cue('success');
          commitPick();
          return;
        }
        readingLog.pick(previous ? 'pick-changed' : 'book-selected', {
          contentId, from: previous?.contentId ?? null, learnerId: learnerRef.current?.id ?? null,
        });
        cue('success');
        setDeadline(Date.now() + confirmMs);
        loadBook(contentId);
        return;
      }
      case 'on-deck':
      case 'on-deck-rescoped': {
        if (!payload.contentId || !payload.pickId) return;
        const previous = onDeckRef.current;
        const scope = {
          contentId: payload.contentId, pickId: payload.pickId,
          learnerId: payload.learnerId ?? null,
          learnerName: payload.learnerId === learnerRef.current?.id ? learnerRef.current?.name ?? null
            : (previous?.pickId === payload.pickId && previous.learnerId === payload.learnerId ? previous.learnerName : null),
          title: previous?.pickId === payload.pickId ? previous.title : null,
          image: previous?.pickId === payload.pickId ? previous.image : null,
        };
        onDeckRef.current = scope;
        setOnDeck(scope);
        readingLog.pick(payload.event === 'on-deck' ? 'on-deck' : 'on-deck-rescoped', {
          contentId: scope.contentId, pickId: scope.pickId, learnerId: scope.learnerId,
        });
        cue('success');
        decorateOnDeck(scope);
        return;
      }
      case 'on-deck-advanced': {
        if (!payload.contentId || !payload.pickId) return;
        commitNext(payload);
        return;
      }
      case 'book-refused': {
        // D5, assignment mode: one story at a time.
        // Books the child could read instead (read-recently only). Shown as
        // covers under the refusal, so a child who cannot read knows which
        // physical books to go and get.
        const suggestions = (Array.isArray(payload.suggestions) ? payload.suggestions : [])
          .filter((b) => typeof b?.contentId === 'string' && b.contentId)
          .slice(0, MAX_SUGGESTIONS)
          .map((b) => ({ contentId: b.contentId, title: b.title ?? null }));
        readingLog.pick('book-refused', {
          contentId: payload.contentId ?? null, reason: payload.reason ?? null,
          lastReadOn: payload.lastReadOn ?? null, noRepeatDays: payload.noRepeatDays ?? null,
          suggestions: suggestions.length,
        });
        cue('warn');
        if (payload.reason === 'read-recently') {
          // Assignment mode, a book finished within `noRepeatDays`. The session
          // is untouched; the child just picks another.
          say({
            tone: 'warn', title: readRecentlyTitle(payload.lastReadOn, payload.today), detail: 'Pick a different book!',
            ...(suggestions.length ? { suggestions } : {}),
          });
          return;
        }
        say({ tone: 'warn', title: 'Finish this one first', detail: "We'll pick the next book when this story ends." });
        return;
      }
      case 'book-unknown': {
        // D9: say so on screen. The backend still writes the observed-registry
        // entry and sends the push — this is only the child's half.
        readingLog.pick('book-unknown', { tagUid: payload.tagUid ?? null });
        cue('warn');
        say({ tone: 'warn', title: "I don't know that book yet", detail: 'Ask a grown-up to add it.' });
        return;
      }
      case 'session-refused': {
        // D2 — a card tapped while unrelated content plays. No session opened
        // and nothing touched the TV; this notice is the ENTIRE feedback the
        // child gets, and it renders with no session behind it (see the widget's
        // idle branch). A reading session never seizes the TV from whoever is
        // already watching it — but it does have to say so.
        readingLog.session('session-refused', {
          learnerId: payload.learnerId ?? null, reason: payload.reason ?? null,
        });
        cue('warn');
        say({
          tone: 'warn',
          title: 'Something else is playing',
          detail: 'We can read when this is finished.',
        });
        return;
      }
      case 'session-switch-refused': {
        readingLog.session('session-switch-refused', {
          learnerId: payload.learnerId ?? null,
          currentLearnerId: payload.currentLearnerId ?? null,
          sessionId: payload.currentSessionId ?? null,
          state: payload.state ?? null,
          reason: payload.reason ?? null,
        });
        cue('warn');
        say({
          tone: 'warn',
          title: 'Finish this first',
          detail: 'Story Time is still in use.',
        });
        return;
      }
      case 'session-error': {
        readingLog.error('session-error', { reason: payload.reason ?? null, learnerId: payload.learnerId ?? null });
        cue('warn');
        say({ tone: 'warn', title: "I can't check your reading list", detail: 'You can still pick a book.' });
        return;
      }
      default:
        // `session-update` and anything else on this topic: the screen owns its
        // own view state, and the session's mirror of it is not an instruction.
        readingLog.screen('event-ignored', { event: payload?.event ?? null });
    }
  }, [adopt, commitNext, commitPick, confirmMs, cue, decorateOnDeck, loadBook, loadSummary, location, rememberPresentation, say]);

  useWebSocketSubscription(readingTopic(location), handle, [handle]);

  // Events are deliberately not a durable queue.  Hydrate after subscribing
  // so a cold TV or an auto-reloaded page cannot miss its only `session-open`.
  useEffect(() => {
    let cancelled = false;
    let retryTimer = null;
    const startedAt = Date.now();
    const retryWithinBudget = (reason) => {
      if (cancelled) return;
      if (Date.now() - startedAt >= HYDRATE_RECOVERY_BUDGET_MS) {
        readingLog.warn('session-hydration-timeout', { location, reason });
        return;
      }
      retryTimer = setTimeout(hydrate, STARTING_HYDRATE_RETRY_MS);
    };
    const hydrate = async () => {
      const result = await schoolApi.readingSession(location);
      if (cancelled) return;
      if (!result.ok) {
        retryWithinBudget('snapshot-unavailable');
        return;
      }
      const session = result.ok ? result.data?.session : null;
      if (!session) return;
      if (session.state === 'starting') {
        retryWithinBudget('session-starting');
        return;
      }
      if (session.pendingPresentation) {
        handle({ event: 'session-present', location, ...session.pendingPresentation });
        return;
      }
      handle({ event: 'session-open', ...session });
    };
    hydrate();
    return () => {
      cancelled = true;
      clearTimeout(retryTimer);
    };
  }, [handle, location, schoolApi]);

  return {
    view,
    learner,
    summary,
    pick,
    onDeck,
    notice,
    idleTimeoutMs,
    confirmRemainingMs,
    confirmTotalMs: confirmRemainingMs === null ? null : confirmMs,
    windDownSeconds: view === 'winding-down' ? windDownSeconds : null,
    windDownTotalSeconds: WIND_DOWN_MS / 1000,
    windDownFailed: view === 'winding-down' && windDownFailed,
    notePlaybackStarted,
    notePlaybackCompleted,
    notePlaybackProgress,
    notePlaybackDismissed,
    dismissNotice: () => say(null),
  };
}

export default useReadingSession;

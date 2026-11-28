import { shortId } from '#system/utils/id.mjs';
import { feedbackItemRef } from '#apps/common/resources/publicResourceRefs.mjs';
import {
  resolveReviewPolicy, isBlankTranscript, reviewTranscript, reviewBlankRun, cooldownMs, recentStrikes,
} from './FeedbackReview.mjs';

/**
 * FeedbackService — app-wide voice-feedback capture.
 *
 * A user records a spoken note (a bug, a layout quirk, an idea) from inside any
 * app. We persist the audio, snapshot whatever app logs were captured at the
 * moment (so they aren't lost), and transcribe the audio in the background. Each
 * feedback item is one timestamped YAML file, scoped to the originating app, so
 * the collection doubles as a triage inbox.
 *
 *   audio  → media/audio/feedback/{app}/{id}.{ext}
 *   item   → data/household/feedback/{app}/{YYYY-MM}/{id}.yml
 *   guard  → data/household/feedback/guard.yml (per-screen cooldowns, blank runs)
 *
 * Children find the recorder too. When a decision gateway is wired, every
 * person's recording is reviewed on its content once transcribed (see
 * FeedbackReview.mjs): a real report alerts a grown-up, a silly or abusive one
 * is kept but dismissed and closes that screen's recorder for a cooldown. The
 * alert therefore waits for the verdict instead of firing on arrival.
 */

/** Thrown by create() while the submitting screen is cooling down. */
export class FeedbackCooldownError extends Error {
  constructor(until, reason) {
    super(`feedback recording paused until ${until}`);
    this.name = 'FeedbackCooldownError';
    this.until = until;
    this.reason = reason || null;
  }
}

const UNIDENTIFIED_DEVICE = 'unidentified';
const deviceKeyOf = (context) => {
  const d = context?.deviceId;
  return typeof d === 'string' && /^[A-Za-z0-9._-]{1,80}$/.test(d) ? d : UNIDENTIFIED_DEVICE;
};

const EXT_BY_MIME = {
  'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a',
  'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav',
};
const safeApp = (s) => typeof s === 'string' && /^[a-z0-9-]{1,40}$/.test(s);
const safeId = (s) => typeof s === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(s);

const TRANSCRIBE_PROMPT = 'A short spoken software-feedback note: a bug report, UX/layout quirk, or feature idea about an app the user was just using.';

/**
 * Path for one feedback item, partitioned by the month in its id.
 * Flat {app}/ directories grow without bound; the month dir is derivable
 * from the id itself, so no index or lookup is needed to find an item.
 *
 * Transition-window asymmetry: list() scans the whole {app}/ tree
 * (recursive: true), so it will surface a not-yet-migrated flat item and
 * report its real id. get()/update()/remove() only ever compute the month
 * path via this function, so that same id 404s on them until the item is
 * actually migrated. The window is the few seconds between deploy and the
 * Task 10 migration step, not a standing condition — do not "fix" this with
 * a flat-path fallback here; that turns a seconds-long gap into permanent
 * dead code that every future reader has to reason about.
 *
 * @param {string} root - absolute path to household/feedback
 * @param {string} app - 'piano' | 'fitness' | ...
 * @param {string} id - '{YYYYMMDDHHMMSS}_{rand}'
 * @returns {string}
 */
export class FeedbackService {
  /**
   * @param {Object} deps
   * @param {Object} [deps.transcriptionService]
   * @param {Object} [deps.logger]
   * @param {Object} [deps.notificationService] - optional; when wired, each
   *   arriving item raises an alert (see #notifyArrival). Optional because
   *   capture must work whether or not anyone is listening.
   * @param {(ref: Object) => string} [deps.resourcePresenter] - required when
   *   notificationService is wired; translates the semantic feedback ref into
   *   a transport URL without teaching this application service API routes.
   */
  constructor({ feedbackRepository, transcriptionService = null, logger = console, notificationService = null, resourcePresenter = null, decisionGateway = null, reviewPolicy = null, now = () => Date.now() }) {
    if (!feedbackRepository) throw new Error('FeedbackService requires a feedbackRepository dependency');
    if (notificationService && typeof resourcePresenter !== 'function') {
      throw new TypeError('FeedbackService requires resourcePresenter when notificationService is configured');
    }
    this.repository = feedbackRepository;
    this.transcription = transcriptionService;
    this.logger = logger;
    this.notifications = notificationService;
    this.resourcePresenter = resourcePresenter;
    this.decisions = decisionGateway;
    this.policy = resolveReviewPolicy(reviewPolicy);
    this.now = now;
  }

  /** True when recordings are reviewed (and so the arrival alert waits for a verdict). */
  _reviewing() {
    return this.policy.enabled && !!this.transcription && !!this.decisions?.evaluate
      && (typeof this.decisions.isConfigured !== 'function' || this.decisions.isConfigured());
  }

  // ── per-screen guard ──────────────────────────────────────────────────────

  _guardFor(state, key) {
    state.devices ||= {};
    state.devices[key] ||= {};
    return state.devices[key];
  }

  _updateGuard(key, mutate) {
    const state = this.repository.loadGuard() || {};
    const entry = this._guardFor(state, key);
    const result = mutate(entry);
    this.repository.saveGuard(state);
    return result;
  }

  /** Current lockout for a screen: { locked, until, reason }. */
  cooldown(deviceId) {
    const key = deviceKeyOf({ deviceId });
    const entry = (this.repository.loadGuard() || {}).devices?.[key];
    const untilMs = entry?.lockedUntil ? Date.parse(entry.lockedUntil) : NaN;
    if (Number.isFinite(untilMs) && untilMs > this.now()) {
      return { locked: true, until: entry.lockedUntil, reason: entry.lockReason || null };
    }
    return { locked: false, until: null, reason: null };
  }

  /** Close a screen's recorder after a non-feedback verdict. Returns the end time. */
  _startCooldown(key, { app, id, verdict }) {
    const nowMs = this.now();
    return this._updateGuard(key, (entry) => {
      const strikes = [...recentStrikes(entry.strikes, nowMs), { at: new Date(nowMs).toISOString(), verdict, app, id }];
      const ms = cooldownMs(strikes.length, this.policy);
      entry.strikes = strikes;
      entry.lockedUntil = new Date(nowMs + ms).toISOString();
      entry.lockReason = verdict;
      this.logger.info?.('feedback.cooldown.started', {
        app, id, deviceId: key, verdict, strikes: strikes.length, minutes: Math.round(ms / 60000), until: entry.lockedUntil,
      });
      return entry.lockedUntil;
    });
  }

  /**
   * Create a feedback item: save audio, write the item, kick off background
   * transcription. Returns the item (transcript fills in asynchronously).
   */
  async create({ app, audioBuffer = null, mimeType = 'audio/webm', durationMs = 0, context = {}, logs = null }) {
    if (!safeApp(app)) throw new Error('invalid app');
    const ctx = context && typeof context === 'object' ? context : {};
    const auto = ctx.auto === true;
    const deviceKey = deviceKeyOf(ctx);

    if (!auto && this.policy.enabled) {
      const lock = this.cooldown(deviceKey);
      if (lock.locked) {
        this.logger.info?.('feedback.cooldown.refused', { app, deviceId: deviceKey, until: lock.until, reason: lock.reason });
        throw new FeedbackCooldownError(lock.until, lock.reason);
      }
    }

    const created = new Date(this.now());
    const stamp = created.toISOString().replace(/[-:T]/g, '').slice(0, 14); // YYYYMMDDhhmmss
    const id = `${stamp}_${shortId(6)}`;
    const hasAudio = !!(audioBuffer && audioBuffer.length);
    const ext = EXT_BY_MIME[mimeType] || 'webm';
    let audioRel = null;
    if (hasAudio) {
      audioRel = this.repository.saveAudio({ app, id, extension: ext, bytes: audioBuffer });
    }

    const canTranscribe = hasAudio && !!this.transcription;
    const item = {
      id,
      app,
      created: created.toISOString(),
      status: 'new', // new | triaged | done
      durationMs: Number(durationMs) || 0,
      audio: audioRel,
      transcript: null,
      transcriptStatus: canTranscribe ? 'pending' : 'unavailable',
      context: ctx,
      logs: logs || null,
    };
    // saveYaml creates the month dir (and every parent) before writing —
    // see FileIO.mjs saveYaml's own fs.mkdirSync(dir, { recursive: true }).
    this.repository.save(item);
    this.logger.info?.('feedback.created', { app, id, deviceId: deviceKey, durationMs: item.durationMs, hasAudio, willTranscribe: canTranscribe });

    // Machine reports are never reviewed. Without a reviewer the alert goes
    // out on arrival, as it always has.
    if (auto || !this._reviewing()) {
      this._notifyArrival(item);
      if (canTranscribe) this._transcribeInBackground(app, id, audioBuffer, { review: false });
      return item;
    }
    if (canTranscribe) {
      this._transcribeInBackground(app, id, audioBuffer, { review: true, deviceKey });
    } else {
      // Pressed record and sent nothing: blank, nothing to read.
      item.review = { verdict: 'blank', reviewedAt: new Date(this.now()).toISOString() };
      this.repository.save(item);
      this._afterBlank(item, deviceKey)
        .then(() => { if (this.repository.load(app, id)) this.repository.save(item); })
        .catch((err) => this.logger.warn?.('feedback.review.failed', { app, id, error: err.message }));
    }
    return item;
  }

  /**
   * Review a transcribed recording and act on the verdict. Saved onto the item
   * BEFORE transcriptStatus turns 'done', so the overlay's poll sees the
   * verdict (and any cooldown) in the same response as the transcript.
   */
  async _reviewItem(item, deviceKey) {
    const nowIso = () => new Date(this.now()).toISOString();
    if (isBlankTranscript(item.transcript, TRANSCRIBE_PROMPT)) {
      item.review = { verdict: 'blank', reviewedAt: nowIso() };
      return { blank: true };
    }
    this._updateGuard(deviceKey, (entry) => { entry.blankRun = []; entry.lastSpokenAt = nowIso(); });
    const r = await reviewTranscript({
      gateway: this.decisions, app: item.app, transcript: item.transcript, durationMs: item.durationMs, policy: this.policy,
    });
    item.review = { verdict: r.verdict, confidence: r.confidence, model: r.model, reviewedAt: nowIso() };
    if (r.raw && r.raw !== r.verdict) item.review.leaning = r.raw;
    if (r.error) {
      item.review.error = r.error;
      this.logger.warn?.('feedback.review.unavailable', { app: item.app, id: item.id, error: r.error });
    }
    this.logger.info?.('feedback.review.verdict', {
      app: item.app, id: item.id, deviceId: deviceKey, verdict: r.verdict, raw: r.raw || null, confidence: r.confidence, model: r.model,
    });
    if (r.verdict !== 'feedback') {
      item.status = 'dismissed';
      item.review.cooldownUntil = this._startCooldown(deviceKey, { app: item.app, id: item.id, verdict: r.verdict });
    }
    return { blank: false };
  }

  /**
   * A blank recording joins the screen's current run of blanks. One blank is
   * never judged; once the run reaches blankRunReviewAfter, the run itself is
   * reviewed (and again with each further blank).
   */
  async _afterBlank(item, deviceKey) {
    const nowMs = this.now();
    const { run, lastSpokenAt, alertedAt } = this._updateGuard(deviceKey, (entry) => {
      entry.blankRun = [...(entry.blankRun || []), { id: item.id, app: item.app, at: item.created, durationMs: item.durationMs }].slice(-20);
      return { run: entry.blankRun, lastSpokenAt: entry.lastSpokenAt || null, alertedAt: entry.equipmentAlertAt || null };
    });
    this.logger.info?.('feedback.review.blank', { app: item.app, id: item.id, deviceId: deviceKey, runLength: run.length });
    if (run.length < this.policy.blankRunReviewAfter) return;

    const r = await reviewBlankRun({ gateway: this.decisions, run, lastSpokenAt, nowMs, policy: this.policy });
    this.logger.info?.('feedback.review.blank-run', {
      app: item.app, id: item.id, deviceId: deviceKey, runLength: run.length, cause: r.cause, confidence: r.confidence, model: r.model, error: r.error || null,
    });
    if (r.cause === 'misuse') {
      const until = this._startCooldown(deviceKey, { app: item.app, id: item.id, verdict: 'blank-misuse' });
      this._updateGuard(deviceKey, (entry) => { entry.blankRun = []; });
      // The caller saves the item; mutate it rather than a second copy.
      item.status = 'dismissed';
      item.review = { ...(item.review || {}), verdict: 'blank-misuse', confidence: r.confidence, model: r.model, cooldownUntil: until };
    } else if (r.cause === 'equipment') {
      // One alert per screen per day: a dead microphone is one problem.
      const alreadyToday = alertedAt && nowMs - Date.parse(alertedAt) < 24 * 60 * 60 * 1000;
      if (!alreadyToday) {
        this._updateGuard(deviceKey, (entry) => { entry.equipmentAlertAt = new Date(nowMs).toISOString(); });
        this._notifyMicrophone(item, deviceKey, run.length);
      }
    }
  }

  _notifyMicrophone(item, deviceKey, runLength) {
    if (!this.notifications?.send) return;
    try {
      this.notifications.send({
        title: 'Feedback microphone may not be working',
        body: `${runLength} feedback recordings in a row from ${deviceKey} came back with no words in them.`,
        category: 'system',
        urgency: 'normal',
        actions: [{ label: 'Open the last one', action: 'open', data: { url: this.resourcePresenter(feedbackItemRef(item.app, item.id)) } }],
        metadata: { app: item.app, id: item.id, deviceId: deviceKey, kind: 'feedback-microphone' },
        dedupeKey: `feedback-microphone:${deviceKey}`,
      })?.catch?.((err) => this.logger.warn?.('feedback.notify-failed', { app: item.app, id: item.id, error: err.message }));
    } catch (err) {
      this.logger.warn?.('feedback.notify-failed', { app: item.app, id: item.id, error: err.message });
    }
  }

  /**
   * Tell somebody an item arrived.
   *
   * A machine report and a person's recording want different urgency. A child
   * recording a complaint is a direct request for a human, and app-only routing
   * would leave it unread — that is the whole reason the inbox went unwatched.
   * A machine report is the paper trail for an incident the stall detector has
   * already paged about, so it stays an in-app card; paging twice for one event
   * teaches people to ignore both.
   *
   * Fire-and-forget and fail-soft. Capture is the valuable part, and a dead
   * Telegram must never cost us the report it was announcing.
   */
  _notifyArrival(item) {
    if (!this.notifications?.send) return;
    const auto = item.context?.auto === true;
    const reason = typeof item.context?.reason === 'string' ? item.context.reason : null;
    const seconds = Math.round((item.durationMs || 0) / 1000);

    try {
      this.notifications.send({
        title: auto ? 'A screen filed a report' : 'New feedback recording',
        body: auto
          ? `${item.app} filed itself a report (${reason || 'no reason given'}). `
            + 'The last 150 client log events are attached to the item.'
          : `Somebody recorded ${seconds ? `${seconds}s of ` : ''}feedback about ${item.app}.`,
        category: 'system',
        urgency: auto ? 'normal' : 'high',
        // There is no admin UI route for the inbox yet, so this links the API
        // endpoint, which is complete and returns the whole item — transcript,
        // context and the attached log ring. A JSON page beats a 404; point this
        // at the UI the day one exists.
        actions: [{ label: 'Read the report', action: 'open', data: {
          url: this.resourcePresenter(feedbackItemRef(item.app, item.id)),
        } }],
        metadata: { app: item.app, id: item.id, auto },
        // Machine reports of one reason collapse into the category cooldown; a
        // jank episode that recurs all evening is one nudge. Every human
        // recording is its own ask and keys uniquely.
        dedupeKey: auto
          ? `feedback-auto:${item.app}:${reason || 'unknown'}`
          : `feedback:${item.app}:${item.id}`,
      })?.catch?.((err) => this.logger.warn?.('feedback.notify-failed', { app: item.app, id: item.id, error: err.message }));
    } catch (err) {
      this.logger.warn?.('feedback.notify-failed', { app: item.app, id: item.id, error: err.message });
    }
  }

  _transcribeInBackground(app, id, audioBuffer, { review = false, deviceKey = UNIDENTIFIED_DEVICE } = {}) {
    // Returned so tests can await the whole pipeline; production callers don't.
    return Promise.resolve()
      .then(() => this.transcription.transcribe(audioBuffer, { prompt: TRANSCRIBE_PROMPT }))
      .then(async (result) => {
        const text = (typeof result === 'string' ? result : result?.text || '').trim();
        const item = this.repository.load(app, id);
        if (!item) return; // deleted (Redo) before the transcript landed
        item.transcript = text;
        this.logger.info?.('feedback.transcribed', { app, id, chars: text.length });
        let outcome = null;
        if (review) {
          try {
            outcome = await this._reviewItem(item, deviceKey);
            if (outcome.blank) await this._afterBlank(item, deviceKey);
          } catch (err) {
            this.logger.warn?.('feedback.review.failed', { app, id, error: err.message });
          }
        }
        // Redo may have deleted it while the reviewer was thinking.
        if (!this.repository.load(app, id)) return;
        item.transcriptStatus = 'done';
        this.repository.save(item);
        if (review && !outcome?.blank && (!item.review || item.review.verdict === 'feedback')) {
          this._notifyArrival(item);
        }
      })
      .catch((err) => {
        const item = this.repository.load(app, id);
        if (item) { item.transcriptStatus = 'failed'; item.transcriptError = err.message; this.repository.save(item); }
        this.logger.error?.('feedback.transcribe-failed', { app, id, error: err.message });
        // Nothing to review, so a person's recording still reaches somebody.
        if (item && review) this._notifyArrival(item);
      });
  }

  _allApps() {
    return this.repository.listApps();
  }

  /**
   * Inbox listing — summaries across all apps (or one app), newest first.
   *
   * Items now live one month dir down from {app}/ (see feedbackItemPath), so
   * this has to descend a level rather than reading {app}/ as a flat
   * directory of files — a plain (non-recursive) listYamlFiles would silently
   * stop seeing anything once items move into {app}/{YYYY-MM}/. recursive:
   * true also still finds any pre-migration items left flat in {app}/, so
   * this reads correctly on both sides of the Task 10 migration.
   */
  list({ app = null } = {}) {
    const apps = app ? (safeApp(app) ? [app] : []) : this._allApps();
    const items = [];
    for (const a of apps) {
      for (const d of this.repository.list(a)) {
        // The filename (or "{YYYY-MM}/{filename}" once partitioned) is not
        // the public id once nested — trust the id the item was saved with.
        const id = d.id;
        const t = d.transcript || null;
        items.push({
          id, app: a,
          created: d.created || null,
          status: d.status || 'new',
          durationMs: d.durationMs || 0,
          transcriptStatus: d.transcriptStatus || null,
          transcript: t && t.length > 240 ? `${t.slice(0, 240)}…` : t,
          verdict: d.review?.verdict || null,
          route: d.context?.route || null,
          hasAudio: !!d.audio,
        });
      }
    }
    items.sort((a, b) => String(b.created || b.id).localeCompare(String(a.created || a.id)));
    return items;
  }

  get(app, id) {
    if (!safeApp(app) || !safeId(id)) return null;
    return this.repository.load(app, id);
  }

  update(app, id, patch = {}) {
    const item = this.get(app, id);
    if (!item) return null;
    if (typeof patch.status === 'string') item.status = patch.status;
    if (typeof patch.notes === 'string') item.notes = patch.notes;
    this.repository.save(item);
    return item;
  }

  remove(app, id, { requester = null } = {}) {
    if (!safeApp(app) || !safeId(id)) return false;
    const item = this.get(app, id);
    if (!item) return false;
    const ok = this.repository.remove(item);
    this.logger.info?.('feedback.deleted', {
      app, id, ok: !!ok, requester, deviceId: item.context?.deviceId || null, verdict: item.review?.verdict || null,
    });
    return ok;
  }

  audioResource(app, id) {
    if (!safeApp(app) || !safeId(id)) return null;
    return this.repository.findAudioResource(app, id);
  }
}

export default FeedbackService;

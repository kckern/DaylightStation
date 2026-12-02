/**
 * ShareRouter — one way in for anything shared from the phone. It finds the
 * URL in the shared text and hands it to the first handler that takes it.
 *
 * A handler (registered by the app that owns that kind of thing):
 *   kind                         'media', ... (logs only; each answer names its own kind)
 *   matches(url) -> boolean
 *   accept({ url, target, username, inputId, origin? }) -> summary | Promise<summary>   (returns at once;
 *                                work runs on; origin: who asked, for a link played from the household site)
 *   status(jobId) -> object|null (or a Promise)     (optional)
 *   media(jobId) -> opaque media resource|null      (optional)
 *   thumbnail(jobId) -> { contentType, body }|null  (optional)
 *   retry(jobId, { target }) -> { ok, summary }|{ ok: false, reason }|null  (optional)
 *
 * A share made more than `maxAgeMs` ago (the phone's recorded time; a share
 * queued while the phone was offline) is refused: a video that starts on a
 * screen hours after it was shared is a surprise, not a share.
 *
 * The router knows no service by name: which links a handler takes is the
 * handler's (and, below it, its adapters') business.
 *
 * Reference: __docs/reference/core/share.md
 */
import { sharedUrlIn, redactUrls, stripTrackingParams } from '../domain/sharePolicy.mjs';

/** Delivery failures the phone sends again (a 503 or a 429), as opposed to a refusal. */
const RETRYABLE = new Set(['unavailable', 'daily_limit']);

/** What a destination is handed: tracking parameters shed once, the rest of a link exactly as shared. */
function sharedText(text) {
  const clean = stripTrackingParams(text);
  return { text: clean, url: sharedUrlIn(clean) ?? null };
}

/** Shares older than this are refused (the phone queued them while offline). */
export const SHARE_MAX_AGE_MS = 10 * 60_000;

export class ShareRouter {
  #handlers; #logger; #clock; #maxAgeMs; #gateway;

  constructor({ handlers = [], gateway = null, logger = console, clock = Date.now, maxAgeMs = SHARE_MAX_AGE_MS } = {}) {
    for (const h of handlers) {
      if (typeof h?.matches !== 'function' || typeof h?.accept !== 'function') throw new Error('share handler needs matches and accept');
    }
    this.#handlers = handlers;
    this.#logger = logger;
    this.#clock = clock;
    this.#maxAgeMs = maxAgeMs;
    this.#gateway = gateway;
  }

  /** The destinations for what nothing can cast (a ShareGateway), or null. */
  get gateway() { return this.#gateway; }

  /**
   * @param {Date|null} [input.capturedAt] - when the phone captured the share, when believed
   * @param {object|null} [input.origin] - who asked for the load, when not a phone's share (the household site)
   * `target` is a screen, `phone`, or a destination id of the gateway (`journal`): a destination
   * takes the shared text verbatim whatever it is; a screen takes only what a handler casts.
   * @param {string|null} [input.deviceKey] - the phone's household device key (`fleet:<key>`), for the fallback
   *   destination's own device binding when a handler declines the link
   * A link a handler recognises but declines (`{ declined, kind, provider }`: a book not on loan) goes to the
   * gateway's default destination (the Journal), when a phone's user sent it and the destination admits the device.
   * @returns {Promise<{ routed: true, summary: object }|{ routed: false, reason: 'not_castable'|'stale'|'unavailable'|'unknown_user', declined?: string }>}
   */
  async route({ text, target, username, capturedAt = null, inputId = null, origin = null, features = [], deviceKey = null }) {
    // A screen refuses a share made long ago (it would start as a surprise); a destination takes it at
    // its own age limit, a note having none.
    const isDestination = Boolean(this.#gateway?.has(target));
    const maxAge = isDestination ? this.#gateway.maxAgeMs(target) : this.#maxAgeMs;
    if (maxAge != null && capturedAt instanceof Date && this.#clock() - capturedAt.getTime() > maxAge) {
      this.#logger.info?.('share.stale', { target, ageS: Math.round((this.#clock() - capturedAt.getTime()) / 1000) });
      return { routed: false, reason: 'stale' };
    }
    const url = sharedUrlIn(text);
    if (isDestination) return this.#deliver(target, sharedText(text), { username, inputId, capturedAt });
    const handler = url ? this.#handlers.find((h) => h.matches(url)) : null;
    if (!handler) {
      // The host only: the rest of a shared link can say who or what it is about.
      let host = null;
      try { host = url ? new URL(url).hostname : null; } catch { /* not reached: sharedUrlIn parsed it */ }
      this.#logger.info?.('share.unrouted', { host });
      return { routed: false, reason: 'not_castable' };
    }
    const summary = await handler.accept({ url, target, username, inputId, features, ...(origin ? { origin } : {}) });
    if (summary?.declined) return this.#fallback(summary, text, { username, inputId, capturedAt, deviceKey });
    this.#logger.info?.('share.routed', { kind: handler.kind, target });
    return { routed: true, summary };
  }

  /** Shared text (already shed of tracking parameters, see sharedText) to a destination (the Journal). */
  async #deliver(target, shared, { username, inputId, capturedAt }, extra = {}) {
    const delivered = await this.#gateway.deliver(target, shared, { username, inputId, capturedAt });
    if (!delivered?.ok) return { routed: false, reason: delivered?.reason ?? 'unavailable', ...(delivered?.retryAfterSeconds && { retryAfterSeconds: delivered.retryAfterSeconds }) };
    const { ok, reason, ...rest } = delivered;
    this.#logger.info?.('share.routed', { kind: target, target });
    return { routed: true, summary: { kind: target, ok: true, ...extra, ...rest } };
  }

  /**
   * A handler recognised the link and declined it: the owner's rule is that what does not play is kept, so it
   * goes to the default destination. Only for a person's share (the site's `/link` names nobody to save it for),
   * and only where that destination admits the device, as a direct send to it would be checked.
   * `declined: 'unavailable'` (the source did not answer in time, or threw) is not a verdict on the link: it is
   * never saved, and answers `unavailable` so the phone tries the same input again.
   * Logs `share.declined` with its outcome (saved | refused | retry); never the URL.
   */
  async #fallback({ declined, kind = null, provider = null }, text, { username, inputId, capturedAt, deviceKey }) {
    const log = (fallback, outcome) => this.#logger.info?.('share.declined', { kind, provider, reason: declined, fallback, outcome });
    if (declined === 'unavailable') { log(null, 'retry'); return { routed: false, reason: 'unavailable', declined }; }
    const refused = { routed: false, reason: 'not_castable', declined };
    const shared = sharedText(text);
    const chosen = username ? this.#gateway?.defaultFor(shared) : null;
    if (!chosen) { log(null, 'refused'); return refused; }
    const allowed = this.#gateway.allows(chosen.id, deviceKey, username);
    if (allowed === null) { log(chosen.id, 'retry'); return { routed: false, reason: 'unavailable' }; }   // it cannot tell yet (early boot)
    if (!allowed) { log(chosen.id, 'refused'); return refused; }
    const result = await this.#deliver(chosen.id, shared, { username, inputId, capturedAt }, { declined });
    log(chosen.id, result.routed ? 'saved' : (RETRYABLE.has(result.reason) ? 'retry' : 'refused'));
    return result;
  }

  /** Whether a handler casts this link (so the share sheet shows a screen picker, not a destination). */
  canCast(url) {
    return Boolean(url) && this.#handlers.some((h) => h.matches(url));
  }

  /**
   * What a URL would be, for the share sheet: the first handler that takes it
   * describes it (handler.preview(url)); nothing is fetched or started.
   * @returns {Promise<object|null>} null when no handler takes the URL; `{ castable: true }` (no kind: no
   *   client draws a card for it) when a handler takes it but cannot describe it
   */
  async preview(url, { features = [] } = {}) {
    const handler = this.#handlers.find((h) => h.matches(url));
    if (!handler) return null;
    let described = null;
    try { described = await handler.preview?.(url, { features }); } catch (error) {
      this.#logger.warn?.('share.preview.failed', { kind: handler.kind, error: redactUrls(error.message) });
    }
    // The handler's own kind is for logs: a client reads only an answer's kind.
    return described || { castable: true };
  }

  /**
   * Try a started share again for the same or another target (handler.retry).
   * @returns {Promise<{ ok: true, summary: object }|{ ok: false, reason: string }|null>} null when no handler knows the job
   */
  async retry(jobId, { target = null } = {}) {
    for (const h of this.#handlers) {
      const r = await h.retry?.(jobId, { target });
      if (r) return r;
    }
    return null;
  }

  async status(jobId) {
    for (const h of this.#handlers) {
      const s = await h.status?.(jobId);
      if (s) return s;
    }
    return null;
  }

  /** A shared playlist's items (title, still, length, job state), or null. */
  playlistStatus(playlistId) {
    for (const h of this.#handlers) {
      const s = h.playlistStatus?.(playlistId);
      if (s) return s;
    }
    return null;
  }

  /**
   * The item a playlist's queue reached: its job exists now (and the next item's); null for an unknown or replaced
   * playlist. `options.contentId`: the item's own id as the screen shows it (the item is found by its video).
   */
  playlistItem(playlistId, index, options = undefined) {
    for (const h of this.#handlers) {
      const r = options ? h.playlistItem?.(playlistId, index, options) : h.playlistItem?.(playlistId, index);
      if (r) return r;
    }
    return null;
  }

  /** The job an item already has, without creating one (read-only routes). */
  playlistItemJobId(playlistId, index) {
    for (const h of this.#handlers) {
      const id = h.playlistItemJobId?.(playlistId, index);
      if (id) return id;
    }
    return null;
  }

  /** A playlist item's still through the relay, or null. */
  async playlistThumbnail(playlistId, index) {
    for (const h of this.#handlers) {
      const t = await h.playlistThumbnail?.(playlistId, index);
      if (t) return t;
    }
    return null;
  }

  /** The job's own thumbnail as { contentType, body }, or null. */
  async thumbnail(jobId) {
    for (const h of this.#handlers) {
      const t = await h.thumbnail?.(jobId);
      if (t) return t;
    }
    return null;
  }

  async media(jobId) {
    for (const h of this.#handlers) {
      const m = await h.media?.(jobId);
      if (m) return m;
    }
    return null;
  }
}

export default ShareRouter;

/**
 * ShareGateway — the receivers of shared content that are not a screen casting a
 * video. Registered in one place (composition), in priority order; which one takes
 * non-castable content by default comes from config (`fallback`). A future Notebook
 * is one more destination and a config line.
 *
 * Casting a video to a screen stays the share router's handlers (the first rung: a
 * shared link they take is cast); everything else lands here.
 *
 * Reference: __docs/reference/core/share.md (Adding a share destination)
 */
import { isShareDestination } from './ports/IShareDestination.mjs';

export class ShareGateway {
  #destinations; #labels; #fallback; #logger;

  /**
   * @param {object} deps
   * @param {Array} deps.destinations - IShareDestination, in priority order
   * @param {Object<string,string>} [deps.labels] - id -> label from config (wins over the adapter's)
   * @param {string|null} [deps.fallback] - the id that takes non-castable content by default
   */
  constructor({ destinations = [], labels = {}, fallback = null, logger = console } = {}) {
    for (const d of destinations) if (!isShareDestination(d)) throw new Error('share destination needs id, accepts and deliver');
    this.#destinations = destinations;
    this.#labels = labels;
    this.#fallback = fallback;
    this.#logger = logger;
  }

  #labelOf(d) { return this.#labels[d.id] || d.label || d.id; }
  get ids() { return this.#destinations.map((d) => d.id); }
  has(id) { return this.#destinations.some((d) => d.id === id); }

  /**
   * Whether a device may send to this destination for this user, by the DESTINATION'S own binding
   * (the share binding admits the phone; the destination may bind devices more narrowly). A
   * destination that declares no `allows` leaves it to the share binding. `null` = cannot tell yet.
   */
  allows(id, deviceKey, username) {
    const d = this.#destinations.find((x) => x.id === id);
    if (!d) return false;
    if (typeof d.allows !== 'function') return true;
    try {
      const answer = d.allows(deviceKey, username);
      return answer === null ? null : answer !== false;   // null: it cannot tell yet (not built): the send is retryable, not refused
    } catch { return false; }
  }

  /** How old a share to this destination may be (ms), or null for no limit: a note is as good late as early. */
  maxAgeMs(id) {
    const d = this.#destinations.find((x) => x.id === id);
    return Number.isFinite(d?.maxAgeMs) ? d.maxAgeMs : null;
  }

  /** Destinations that take this content, in priority order, as { id, label }. */
  destinationsFor(shared) {
    return this.#destinations.filter((d) => { try { return d.accepts(shared); } catch { return false; } })
      .map((d) => ({ id: d.id, label: this.#labelOf(d) }));
  }

  /** The default among those that accept: the configured fallback when it does, else the first. */
  defaultFor(shared) {
    const accepting = this.destinationsFor(shared);
    return accepting.find((d) => d.id === this.#fallback) ?? accepting[0] ?? null;
  }

  /**
   * What the share sheet shows for content nothing can cast.
   * @returns {Promise<{ kind: 'text', castable: false, title: string|null, destination: {id,label}|null, destinations: Array }>}
   */
  async preview(shared) {
    const destinations = this.destinationsFor(shared);
    const chosen = this.defaultFor(shared);
    let extra = null;
    if (chosen) {
      const d = this.#destinations.find((x) => x.id === chosen.id);
      try { extra = (await d.preview?.(shared)) ?? null; } catch (error) {
        this.#logger.warn?.('share.destination.preview-failed', { id: chosen.id, error: String(error.message).slice(0, 80) });
      }
    }
    return {
      kind: 'text', castable: false,
      title: typeof extra?.title === 'string' && extra.title.trim() ? extra.title.trim() : null,
      destination: chosen, destinations,
    };
  }

  /**
   * Deliver to one destination by id.
   * @returns {Promise<{ ok: true, ...summary }|{ ok: false, reason: string }|null>} null for an unknown id
   */
  async deliver(id, shared, sharer) {
    const d = this.#destinations.find((x) => x.id === id);
    if (!d) return null;
    try {
      return await d.deliver(shared, sharer);
    } catch (error) {
      this.#logger.warn?.('share.destination.deliver-failed', { id, error: String(error.message).slice(0, 80) });
      return { ok: false, reason: 'unavailable' };
    }
  }
}

export default ShareGateway;

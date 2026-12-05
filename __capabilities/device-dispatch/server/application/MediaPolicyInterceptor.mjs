/**
 * MediaPolicyInterceptor — a content interceptor that refuses a trigger's
 * content before anything wakes, when the reader asks for it.
 *
 * Applies to DIRECT dials only: content a reader took from what someone typed
 * (`dial_plex`), not content a listed code or tag maps to. A listed code is
 * the household's own binding, trusted the way an NFC tag is, and may name
 * any source (an Audiobookshelf UUID, a Plex key).
 *
 * For a direct dial, the item must exist, and when the reader declares a
 * `media_policy` it must also be inside it (MediaPolicyGate). A reader with
 * neither `dial_plex` nor `media_policy` is not touched.
 *
 * FAILS CLOSED. A reader that declared a policy gets a refusal when the item
 * cannot be looked up or the lookup throws, never "play it anyway". Without
 * this, a mistyped number woke the bedroom bulb speaker, and its light, for
 * content that did not exist (2026-12-04).
 *
 * A refusal is a claim (`claimed: true, refused: true`): the content handler
 * returns it and nothing is dispatched.
 *
 * Layer: APPLICATION. Its collaborators are injected:
 *   readerFor(location) -> { media_policy?, dial_plex? } | null
 *   isListed(location, contentId) -> true when a listed code maps to it
 *   lookupItem(contentId) -> item | null (missing) | undefined (cannot ask)
 *   gate.decide(item, policy) -> { effect, reason }
 *
 * @module applications/trigger/MediaPolicyInterceptor
 */
import { PhoneResolver } from '../domain/services/PhoneResolver.mjs';

/**
 * The content IDs a phone reader's listed codes map to, resolved exactly as a
 * dial would be. Used as `isListed`, so listed codes are trusted.
 */
export function listedPhoneContentIds({ phone, location, contentIdResolver }) {
  const ids = new Set();
  for (const code of Object.keys(phone?.codes || {})) {
    const intent = PhoneResolver.resolve({ location, value: code, registry: phone, contentIdResolver });
    if (intent?.content) ids.add(intent.content);
  }
  return ids;
}

export class MediaPolicyInterceptor {
  #readerFor; #isListed; #lookupItem; #gate; #logger;

  constructor({ readerFor, isListed = () => false, lookupItem, gate = null, logger = console } = {}) {
    if (typeof readerFor !== 'function') throw new Error('MediaPolicyInterceptor requires readerFor');
    if (typeof lookupItem !== 'function') throw new Error('MediaPolicyInterceptor requires lookupItem');
    this.#readerFor = readerFor;
    this.#isListed = isListed;
    this.#lookupItem = lookupItem;
    this.#gate = gate;
    this.#logger = logger;
  }

  async claim(response) {
    const location = response?.location ?? null;
    const reader = location ? this.#readerFor(location) : null;
    const policy = reader?.media_policy ?? null;
    if (!policy && !reader?.dial_plex) return null;

    const contentId = response?.expression?.contentId ?? null;
    try {
      if (this.#isListed(location, contentId)) return null;
    } catch { /* an unreadable code list is no reason to trust a typed number */ }
    const refuse = (reason, extra = {}) => {
      this.#log('warn', 'trigger.media-policy.refused', { location, contentId, reason, ...extra });
      return { claimed: true, refused: true, by: 'media-policy', reason, ok: false };
    };

    let item;
    try {
      item = await this.#lookupItem(contentId);
    } catch (err) {
      return refuse('lookup_failed', { error: err?.message ?? String(err) });
    }
    if (item === null) return refuse('not_found');
    if (item === undefined) return refuse('cannot_check');

    if (policy) {
      if (!this.#gate?.decide) return refuse('no_policy_gate');
      let decision;
      try {
        decision = await this.#gate.decide(item, policy);
      } catch (err) {
        return refuse('policy_failed', { error: err?.message ?? String(err) });
      }
      if (decision?.effect !== 'allow') return refuse('not_allowed', { policyReason: decision?.reason ?? null });
      this.#log('info', 'trigger.media-policy.allowed', { location, contentId, by: decision.reason, title: item.title ?? null });
    }
    return null;
  }

  #log(level, event, data) {
    try { this.#logger?.[level]?.(event, data); } catch { /* the tap outranks the log line */ }
  }
}

export default MediaPolicyInterceptor;

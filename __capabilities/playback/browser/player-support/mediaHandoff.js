/**
 * A prepared media element handed to the next VideoPlayer mount: a seamless source swap.
 *
 * An app that knows a better source for the playing item (the share's fetched file, while its stream plays)
 * prepares a second <video> itself, hidden in the Player's shell (`stageHandoffElement`: the `.player` root,
 * which outlives a SinglePlayer remount), brings it to the stream's position and plays it in sync. Once it is
 * visible it offers it here under its URL (`offerMediaHandoff`) and re-adopts the item; the remounted
 * VideoPlayer whose `mediaUrl` names the same resource takes the element (`takeMediaHandoff`) instead of
 * creating one, so the picture never goes away and nothing buffers. An offer nobody takes is disposed.
 *
 * Reference: __docs/reference/content/content-playback.md (the frame slot: a seamless source handoff)
 */

/** An offer is kept this long for the next mount, then disposed. */
export const HANDOFF_TTL_MS = 10_000;

const offers = new Map();   // resource key -> { element, timer }

/** The resource a URL names, ignoring origin and query (the play response may add either). */
export function handoffKey(url) {
  if (typeof url !== 'string' || !url) return null;
  try { return new URL(url, 'http://handoff.invalid').pathname; } catch { return null; }
}

/** Stop an element for good: no decoding, no network, out of the document. */
export function disposeHandoffElement(element) {
  if (!element) return;
  try { element.pause?.(); } catch { /* already stopped */ }
  try { element.removeAttribute?.('src'); element.load?.(); } catch { /* nothing to release */ }
  try { element.remove?.(); } catch { /* not attached */ }
}

/**
 * A hidden, muted <video> in the Player's shell (beside the renderer, which a remount replaces).
 * @param {Element} anchor - the playing media element; its `.player` root is the host
 */
export function stageHandoffElement(anchor, { createElement = () => document.createElement('video') } = {}) {
  const host = anchor?.closest?.('.player') ?? anchor?.parentElement ?? null;
  if (!host) return null;
  const element = createElement();
  element.className = 'player-handoff-element';
  element.muted = true;
  element.playsInline = true;
  element.preload = 'auto';
  element.setAttribute?.('aria-hidden', 'true');
  host.appendChild(element);
  return element;
}

/** Hand `element` to the next mount of `url`; disposed after `ttlMs` if nobody takes it. */
export function offerMediaHandoff(url, element, { ttlMs = HANDOFF_TTL_MS, onExpire = null } = {}) {
  const key = handoffKey(url);
  if (!key || !element) return false;
  const previous = offers.get(key);
  if (previous && previous.element !== element) { clearTimeout(previous.timer); disposeHandoffElement(previous.element); }
  const timer = setTimeout(() => {
    if (offers.get(key)?.element !== element) return;
    offers.delete(key);
    disposeHandoffElement(element);
    onExpire?.();
  }, ttlMs);
  offers.set(key, { element, timer });
  return true;
}

/** The element offered for `url`, once (null when none). */
export function takeMediaHandoff(url) {
  const key = handoffKey(url);
  const offer = key ? offers.get(key) : null;
  if (!offer) return null;
  offers.delete(key);
  clearTimeout(offer.timer);
  return offer.element;
}

/** Withdraw an offer that was not taken (the swap was refused): the element is the caller's again. */
export function withdrawMediaHandoff(url) {
  return takeMediaHandoff(url);
}

export function resetMediaHandoffsForTests() {
  for (const { timer } of offers.values()) clearTimeout(timer);
  offers.clear();
}

/**
 * Ephemeral content: items that are played once and kept nowhere. A video
 * shared from the phone (`share:<job>`) is one: no playhead, no watch history,
 * no play-ledger row, no recent / carry-on / continue / suggestions entry, no
 * favourite, no watched mark.
 *
 * Two ways to know, both used: the id's source prefix (works when the item can
 * no longer be resolved, e.g. its job failed or the app restarted) and the
 * item's own `metadata.ephemeral`.
 *
 * Reference: __docs/reference/core/share.md
 */
export const EPHEMERAL_SOURCES = Object.freeze(['share']);

/** @param {unknown} contentId */
export function isEphemeralContentId(contentId) {
  const id = typeof contentId === 'string' ? contentId.trim() : '';
  const colon = id.indexOf(':');
  return colon > 0 && EPHEMERAL_SOURCES.includes(id.slice(0, colon).toLowerCase());
}

/** @param {{ id?: string, contentId?: string, metadata?: { ephemeral?: boolean } }|null} item */
export function isEphemeralItem(item) {
  return item?.metadata?.ephemeral === true || isEphemeralContentId(item?.contentId ?? item?.id);
}

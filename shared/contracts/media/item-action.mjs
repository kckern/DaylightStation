/** Decode the additive wake/load operation without losing its tap identity. */
export function decodeItemAction(value) {
  if (value == null) return null;
  const action = typeof value === 'string' ? JSON.parse(value) : value;
  if (!action || !['playNow', 'shuffle', 'playNext', 'playFirst', 'add'].includes(action.kind)
    || typeof action.operationId !== 'string' || !action.operationId
    || !Number.isFinite(action.tappedAt)
    || typeof action.item?.contentId !== 'string' || !action.item.contentId) {
    throw new TypeError('Invalid item action');
  }
  const item = withKnownPlayContext(action.item);
  const collectionItems = collectionItemsOf(action);
  const { collectionPlayContext: _shared, ...rest } = action;
  return { ...rest, item, ...(collectionItems !== undefined ? { collectionItems } : {}), op: 'item-action' };
}

/**
 * Several leaf items played as one queue (History's replay) travel in a GET
 * query, so each entry is cut to what a screen needs to queue it (its id and
 * title; the Player reads the rest) and the play context is sent once, as
 * `collectionPlayContext`, instead of once per entry. Every decoder applies it
 * to the entries (collectionItemsOf). An action without a collection is
 * returned as it was.
 * @param {Object} action - an item action whose `collectionItems` are leaf queue inputs
 * @returns {Object}
 */
export function compactCollection(action) {
  if (!action || !Array.isArray(action.collectionItems) || !action.collectionItems.length) return action;
  const shared = knownPlayContext(action.collectionItems.find((entry) => entry?.playContext)?.playContext);
  // Titles, in play order, while the encoded collection stays inside its budget:
  // the first items (the ones that play soonest) keep theirs.
  const entries = action.collectionItems.filter((entry) => typeof entry?.contentId === 'string' && entry.contentId);
  let used = entries.reduce((sum, { contentId }) => sum + encodedLength({ contentId }) + 3, 0);
  const collectionItems = entries.map(({ contentId, title }) => {
    const text = wireTitle(title);
    if (!text) return { contentId };
    const extra = encodedLength({ contentId, title: text }) - encodedLength({ contentId });
    if (used + extra > COLLECTION_WIRE_BUDGET) return { contentId };
    used += extra;
    return { contentId, title: text };
  });
  return { ...action, collectionItems, ...(shared ? { collectionPlayContext: shared } : {}) };
}

/**
 * The longest title a compacted entry carries. A queue shows it only until the
 * Player has the item's own metadata; fifty long classical titles would
 * otherwise push the query past the 8 KB a proxy accepts.
 */
export const COLLECTION_TITLE_MAX = 48;

/**
 * Encoded characters the compacted entries may take in a query. Fifty bare ids
 * take about 2,500; the rest is spent on titles, so the whole dispatch URL
 * stays well under the 8 KB a proxy accepts whatever the titles are.
 */
export const COLLECTION_WIRE_BUDGET = 4000;

function encodedLength(value) {
  return encodeURIComponent(JSON.stringify(value)).length;
}

function wireTitle(title) {
  if (typeof title !== 'string') return null;
  const text = title.trim();
  if (!text) return null;
  return text.length > COLLECTION_TITLE_MAX ? `${text.slice(0, COLLECTION_TITLE_MAX - 1).trimEnd()}…` : text;
}

/**
 * An action's collection entries with known play-context fields only; an entry
 * without its own context takes the action's shared `collectionPlayContext`.
 * @returns {Object[]|undefined}
 */
export function collectionItemsOf(action) {
  if (!Array.isArray(action?.collectionItems)) return action?.collectionItems;
  const shared = knownPlayContext(action.collectionPlayContext);
  return action.collectionItems.map((entry) => {
    const kept = withKnownPlayContext(entry);
    return shared && kept && typeof kept === 'object' && !kept.playContext ? { ...kept, playContext: shared } : kept;
  });
}

/**
 * The play context fields a screen may receive; the ledger's normaliser
 * validates their values. This list must track the fields of
 * `__app_modules/media/media/server/domain/playContext.mjs`: a field added
 * there is dropped on sends to a screen until it is added here.
 */
const PLAY_CONTEXT_FIELDS = Object.freeze(['surface', 'initiation', 'entry', 'launchedFrom', 'tags', 'audience']);

/**
 * An item's `playContext` passes only as a plain object of the known fields,
 * so arbitrary JSON never reaches a screen. Anything else is dropped.
 */
function withKnownPlayContext(item) {
  if (!item || typeof item !== 'object' || !('playContext' in item)) return item;
  const { playContext, ...rest } = item;
  const kept = knownPlayContext(playContext);
  return kept ? { ...rest, playContext: kept } : rest;
}

/** A play context as a plain object of the known fields, or null. */
function knownPlayContext(playContext) {
  if (!playContext || typeof playContext !== 'object' || Array.isArray(playContext)
    || Object.getPrototypeOf(playContext) !== Object.prototype) return null;
  const kept = {};
  for (const field of PLAY_CONTEXT_FIELDS) if (playContext[field] !== undefined) kept[field] = playContext[field];
  return Object.keys(kept).length ? kept : null;
}

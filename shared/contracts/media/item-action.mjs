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
  const collectionItems = Array.isArray(action.collectionItems) ? action.collectionItems.map(withKnownPlayContext) : action.collectionItems;
  return { ...action, item, ...(collectionItems !== undefined ? { collectionItems } : {}), op: 'item-action' };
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
  if (!playContext || typeof playContext !== 'object' || Array.isArray(playContext)
    || Object.getPrototypeOf(playContext) !== Object.prototype) return rest;
  const kept = {};
  for (const field of PLAY_CONTEXT_FIELDS) if (playContext[field] !== undefined) kept[field] = playContext[field];
  return Object.keys(kept).length ? { ...rest, playContext: kept } : rest;
}

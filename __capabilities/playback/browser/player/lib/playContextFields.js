/**
 * The play context a shared-player progress report carries.
 *
 * A host app (Fitness, Piano) that plays an item as part of its own activity
 * puts how the play started on the item as `playContext` (see the media app's
 * playContext.mjs for the shape). The play ledger keeps the context of the
 * report that opens a row, and the shared Player's own reports usually come
 * first, so every progress report forwards it as `context`. An item without
 * one adds nothing.
 */
export function playContextFields(meta) {
  const playContext = meta?.playContext;
  if (!playContext || typeof playContext !== 'object' || Array.isArray(playContext)) return {};
  return { context: playContext };
}

function hasPlayContext(item) {
  const playContext = item?.playContext;
  return !!playContext && typeof playContext === 'object' && !Array.isArray(playContext);
}

/**
 * The item with its context's `initiation` changed and every other field
 * kept. An item with no context is returned as it is: the ledger keeps its
 * plain gap rule for those.
 */
export function withInitiation(item, initiation) {
  if (!hasPlayContext(item) || item.playContext.initiation === initiation) return item;
  return { ...item, playContext: { ...item.playContext, initiation } };
}

/**
 * A session snapshot whose current item (and its queue entry) now says how
 * its play continues: `resumed` for a reload or a move, which continue
 * someone's play rather than pick it.
 */
export function withCurrentInitiation(snapshot, initiation) {
  if (!snapshot || typeof snapshot !== 'object') return snapshot;
  const queue = snapshot.queue;
  const index = queue?.currentIndex;
  const items = Array.isArray(queue?.items) && Number.isInteger(index) && index >= 0
    ? queue.items.map((item, i) => (i === index ? withInitiation(item, initiation) : item))
    : queue?.items;
  const currentItem = snapshot.currentItem ? withInitiation(snapshot.currentItem, initiation) : snapshot.currentItem;
  if (items === queue?.items && currentItem === snapshot.currentItem) return snapshot;
  return { ...snapshot, ...(queue ? { queue: { ...queue, items } } : {}), currentItem };
}

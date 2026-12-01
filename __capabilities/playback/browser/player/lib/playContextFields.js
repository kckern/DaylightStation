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

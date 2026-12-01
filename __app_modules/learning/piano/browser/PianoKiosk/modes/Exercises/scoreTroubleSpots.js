/**
 * Trouble spots: at the end of a free (Bronze or Silver) run, which notes took wrong keys, and how many.
 * A wrong key pressed while a note is owed adds one to THAT note (the matcher's `eventId` is the owed event);
 * a note with none is clean. It says where and how many, never which pitches were played.
 */

/** `{ [eventId]: wrongKeys }` from the run's observed events. One `wrong` event is one key-down. */
export function tallyWrongs(events) {
  const tally = {};
  for (const event of events ?? []) {
    if (event?.type !== 'wrong' || event.eventId == null) continue;
    tally[event.eventId] = (tally[event.eventId] ?? 0) + 1;
  }
  return tally;
}

/** Splits the run's notes (ids in score order) into clean ones and flagged ones with their wrong-key counts. */
export function troubleSpots(tally, eventIdsInOrder) {
  const clean = []; const flagged = [];
  for (const id of eventIdsInOrder ?? []) {
    const count = tally?.[id] ?? 0;
    if (count > 0) flagged.push({ id, count }); else clean.push(id);
  }
  return { clean, flagged };
}

/** The circled number's text: 1 to 9, then 9+. */
export const badgeLabel = (count) => (count > 9 ? '9+' : String(count));

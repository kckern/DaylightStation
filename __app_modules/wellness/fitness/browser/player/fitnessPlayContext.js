/**
 * The `context` a Fitness play report carries to POST api/v1/play/log.
 *
 * The Fitness app plays a video as part of its own activity (the ride behind a
 * workout), so every report says `surface: 'fitness', initiation: 'app'`. The
 * Media app's start page uses that to leave these plays out of "what someone
 * chose to watch". It goes on every report of a session, not only the first:
 * the ledger keeps the context of whichever report opened its row.
 *
 * `launchContext` is the queue item's launch context (see episodeQueueItem.js:
 * `{ type, id, title, groupId?, groupTitle? }`), the show, season or playlist
 * the episode was launched from. `riderIds` are the household user ids riding
 * now. See __docs/reference/media/media-app-technical.md for the accepted shape.
 */
export function fitnessPlayContext({ launchContext = null, riderIds = [] } = {}) {
  const context = { surface: 'fitness', initiation: 'app' };
  const audience = [...new Set((Array.isArray(riderIds) ? riderIds : [])
    .filter((id) => typeof id === 'string' && id.length > 0))];
  if (audience.length) context.audience = audience;
  if (launchContext && (launchContext.id != null || launchContext.title)) {
    context.launchedFrom = {
      kind: launchContext.type ?? null,
      id: launchContext.id != null ? String(launchContext.id) : null,
      name: launchContext.title ?? null,
    };
  }
  return context;
}

/**
 * Ids of the household riders riding now: riders who have left
 * (`isActive: false`) are out, as in rosterAudience (fitnessAudience.js), and
 * so are guests, who are not household members.
 */
export function riderIdsOf(roster) {
  if (!Array.isArray(roster)) return [];
  return roster
    .filter((entry) => entry && entry.isActive !== false && !entry.isGuest)
    .map((entry) => entry.id || entry.profileId || null)
    .filter((id) => typeof id === 'string' && id.length > 0);
}

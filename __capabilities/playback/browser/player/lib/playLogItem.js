// What a play/log report says about the item playing: its source and its title.
//
// The server looks the item up by the report's `type` (RecordPlaybackProgress
// resolves the content source from it), and that lookup supplies the play
// ledger's kind, parent and grandparent. A Plex play response carries no
// top-level `type` (the Plex PlayableItem sets none; `metadata.type` holds
// 'track'), so a renderer that asks `media.type === 'track'` reports every Plex
// song as `files` and the server finds nothing.

const PLEX_ID = /^plex:/;

/** True when the item is a Plex item, by any of the ways a play response names it. */
export function isPlexMedia(media) {
  if (!media || typeof media !== 'object') return false;
  if (media.type === 'track' || media.metadata?.type === 'track') return true;
  if (media.plex != null) return true;
  return [media.id, media.assetId, media.contentId].some((id) => typeof id === 'string' && PLEX_ID.test(id));
}

/** The play/log `type` for an audio item: 'plex' for a Plex item, else 'files'. */
export function audioPlayLogType(media) {
  return isPlexMedia(media) ? 'plex' : 'files';
}

/**
 * The title a play/log report carries: "Title (Show - Season)" for an episode,
 * "Title (Artist - Album)" for a track. A Plex track's album is `metadata.album`
 * (tracks have no parentTitle); a missing part is left out, never "undefined".
 */
export function playLogTitle(meta) {
  if (!meta || typeof meta !== 'object') return null;
  const pick = (...values) => values.find((v) => typeof v === 'string' && v.trim()) ?? null;
  const title = pick(meta.title);
  const grandparent = pick(meta.grandparentTitle, meta.metadata?.grandparentTitle);
  if (!grandparent) return title;
  const parent = pick(meta.parentTitle, meta.metadata?.parentTitle, meta.album, meta.metadata?.album);
  return `${title ?? ''} (${parent ? `${grandparent} - ${parent}` : grandparent})`;
}

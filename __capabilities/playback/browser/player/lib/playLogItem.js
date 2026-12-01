// What a play/log report says about the item playing: its source and its title.
//
// The server looks the item up by the report's `type` (RecordPlaybackProgress
// resolves the content source from it, an exact source name first, then a
// prefix alias), and that lookup supplies the play ledger's kind, parent and
// grandparent, and the progress namespace. So the type is the item id's own
// source. It is never read from `type` / `metadata.type`: a Plex play response
// has no top-level `type`, and a Libby audiobook part says `track` in its metadata.

const SOURCE_PREFIX = /^([a-z][a-z0-9-]*):/i;

// Audiobookshelf stays `files` until the browser streams the whole book. The
// browser plays only the book's first audio file (AudiobookshelfAdapter
// #toPlayableItem), so its percent is of that file, while a report typed `abs`
// is synced to Audiobookshelf, which marks a book finished at 90%
// (ProgressSyncService). Reporting `abs` could mark a multi-file book finished
// after its first file.
const REPORTED_AS_FILES = new Set(['abs']);

/** The source named by the item's own id (`plex:1` -> 'plex'), or null when it has none. */
export function idSource(media) {
  if (!media || typeof media !== 'object') return null;
  for (const id of [media.assetId, media.id, media.contentId]) {
    const match = typeof id === 'string' ? id.match(SOURCE_PREFIX) : null;
    if (match) return match[1].toLowerCase();
  }
  // A Plex play response also names its rating key as `plex` (a legacy field).
  return media.plex != null ? 'plex' : null;
}

/** The play/log `type` for an audio item: the id's own source, else 'files'. */
export function audioPlayLogType(media) {
  const source = idSource(media);
  if (!source || REPORTED_AS_FILES.has(source)) return 'files';
  return source;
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

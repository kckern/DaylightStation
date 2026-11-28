/**
 * The playback timeline origins (`/play.contentTimeline`) for a source whose
 * renderer plays the WHOLE recording from its first second: a file served as
 * is, an asset original, a resolved stream of a whole video. Its native clock
 * is the content clock, so both origins are 0; a clip window over it
 * (`segment`) is in that same clock and maps through them.
 *
 * Only a video with a known length gets origins: the play response builds a
 * timeline for video types only, and a known end with unknown origins is what
 * reads as "unverified" (the published position froze at the resume point and
 * the natural end could not complete). A length nobody knows (a live stream)
 * describes nothing. A source that plays from an offset (Plex's offset
 * transcodes) must describe its own origins, never these.
 *
 * Reference: __docs/reference/player/playback-quality.md
 */
const VIDEO_TYPES = new Set(['video', 'hls_video', 'dash_video']);

export function wholeMediaTimeline(item) {
  if (!item || !VIDEO_TYPES.has(item.mediaType) || item.isLive === true) return {};
  const duration = Number(item.duration);
  if (!Number.isFinite(duration) || duration <= 0) return {};
  return { contentTimeline: { rendererStartSeconds: 0, contentStartSeconds: 0 } };
}

export default wholeMediaTimeline;

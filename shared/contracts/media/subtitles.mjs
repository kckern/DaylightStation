// Subtitle delivery — which subtitle streams the Player can draw itself
// (a sidecar WebVTT fetched next to the picture) and which must be burned
// into the picture by the media server's transcoder.
//
// Text subtitles (SubRip, ASS/SSA, mov_text, WebVTT, plain text) are lines of
// text with times: the server converts them to WebVTT and the Player renders
// them over the video, so turning them on or off never re-mints the stream
// and never re-encodes the picture. Image subtitles (PGS, VobSub, DVB) are
// bitmaps: only a burn can show them.
//
// Pure functions only; shared by the backend sidecar route and the Player.
// See __docs/reference/player/subtitles.md.

/** Codec names (Plex `Stream.codec`, ffprobe `codec_name`) of text subtitles. */
export const TEXT_SUBTITLE_CODECS = Object.freeze([
  'srt', 'subrip', 'ass', 'ssa', 'mov_text', 'tx3g', 'webvtt', 'vtt', 'text',
]);

/** Codec names of image (bitmap) subtitles: these can only be burned. */
export const IMAGE_SUBTITLE_CODECS = Object.freeze([
  'pgs', 'hdmv_pgs_subtitle', 'vobsub', 'dvd_subtitle', 'dvdsub', 'dvb_subtitle', 'dvbsub', 'dvb_teletext', 'xsub',
]);

export const SUBTITLE_KIND_TEXT = 'text';
export const SUBTITLE_KIND_IMAGE = 'image';

/**
 * 'text' | 'image' | null (unknown codec — treated as image by delivery:
 * burning is the path that has always worked).
 */
export function subtitleKind(codec) {
  if (typeof codec !== 'string' || !codec) return null;
  const c = codec.trim().toLowerCase();
  if (TEXT_SUBTITLE_CODECS.includes(c)) return SUBTITLE_KIND_TEXT;
  if (IMAGE_SUBTITLE_CODECS.includes(c)) return SUBTITLE_KIND_IMAGE;
  return null;
}

/** How a subtitle track reaches the screen: 'sidecar' (Player draws it) or 'burn'. */
export function subtitleDelivery(track) {
  return track?.kind === SUBTITLE_KIND_TEXT ? 'sidecar' : 'burn';
}

const ID = /^\d{1,12}$/;

/** The sidecar WebVTT URL for one Plex subtitle stream of one item, or null. */
export function plexSubtitleSidecarUrl(ratingKey, streamId) {
  const rk = String(ratingKey ?? '').replace(/^plex:/, '');
  const sid = String(streamId ?? '');
  if (!ID.test(rk) || !ID.test(sid)) return null;
  return `/api/v1/proxy/plex/subtitles/${rk}/${sid}.vtt`;
}

/** Parse the ids out of a sidecar request (route params). Invalid → null. */
export function parseSidecarParams({ ratingKey, streamId } = {}) {
  const sid = typeof streamId === 'string' ? streamId.replace(/\.vtt$/i, '') : '';
  if (typeof ratingKey !== 'string' || !ID.test(ratingKey) || !ID.test(sid)) return null;
  return { ratingKey, streamId: sid };
}

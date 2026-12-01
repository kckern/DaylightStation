/**
 * Review playback decision (pure). Decides whether the Admin review player can
 * skip the capped 360p transcode: 'direct' plays the raw part, 'stream' mints
 * uncapped so Plex remuxes, 'transcode' keeps the capped mint.
 */

export const REVIEW_PLAYBACK_REASONS = Object.freeze([
  'fell-back', 'metadata-unavailable', 'multi-part', 'server-no-direct',
  'probe-unavailable', 'metadata-timeout', 'codec-string-unknown', 'browser-cannot-play', 'browser-can-play',
  'high-bit-depth',
]);

const PROFILE_HEX = { baseline: '42E0', 'constrained baseline': '42E0', main: '4D40', high: '6400' };
const CONTAINERS = new Set(['mp4', 'm4v', 'mkv', 'matroska']);

const streams = (media0) => (media0?.Part?.[0]?.Stream) || [];

/** Codec-test MIME string for a Plex Media entry, or null when it is not an h264 file we can name. */
export function reviewMimeType(media0) {
  if (!media0) return null;
  if (!CONTAINERS.has(String(media0.container || '').toLowerCase())) return null;
  if (String(media0.videoCodec || '').toLowerCase() !== 'h264') return null;
  const all = streams(media0);
  const v = all.find((s) => Number(s.streamType) === 1);
  const a = all.find((s) => Number(s.streamType) === 2 && s.selected !== false);
  const profile = PROFILE_HEX[String(v?.profile ?? media0.videoProfile ?? '').toLowerCase()];
  if (!profile) return null;
  const lvl = Number(v?.level);
  const level = (Number.isFinite(lvl) && lvl > 0 ? lvl : 40)
    .toString(16).toUpperCase().padStart(2, '0');
  const aac = String(a?.profile || '').toLowerCase() === 'he-aac' ? 'mp4a.40.5' : 'mp4a.40.2';
  return `video/mp4; codecs="avc1.${profile}${level}, ${aac}"`;
}

/**
 * @param {{media: object|null, probe: ((mime:string)=>string)|null, fallenBack?: boolean}} input
 */
export function chooseReviewPlayback({ media, probe, fallenBack = false }) {
  const media0 = media?.metadata?.Media?.[0] || null;
  const out = (mode, reason, mime = null) => ({
    mode, reason, mime,
    container: media0?.container ?? null,
    videoCodec: media0?.videoCodec ?? null,
    audioCodec: media0?.audioCodec ?? null,
  });
  if (fallenBack) return out('transcode', 'fell-back');
  if (!media || !media0) return out('transcode', 'metadata-unavailable');
  const list = media.metadata.Media;
  if (list.length !== 1 || (media0.Part || []).length !== 1) return out('transcode', 'multi-part');
  if (typeof probe !== 'function') return out('transcode', 'probe-unavailable');
  const mime = reviewMimeType(media0);
  if (!mime) return out('transcode', 'codec-string-unknown');
  let verdict = '';
  try { verdict = probe(mime); } catch { verdict = ''; }
  if (verdict !== 'probably') return out('transcode', 'browser-cannot-play', mime);
  const raw = media.mediaType === 'video' && /\/library\/parts\//.test(media.mediaUrl || '');
  if (raw) return out('direct', 'browser-can-play', mime);
  // A 10-bit stream cannot be remuxed for an 8-bit decoder: Plex would re-encode it at full size.
  if (streams(media0).some((s) => Number(s.streamType) === 1 && Number(s.bitDepth) > 8)) return out('transcode', 'high-bit-depth', mime);
  return out('stream', 'server-no-direct', mime);
}

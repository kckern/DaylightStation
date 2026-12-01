/**
 * Choosing and reading a film's text subtitles for the subtitle-to-cue pipeline.
 * Pure: Plex part streams in, ordered candidates out; subtitle bytes in, timed lines out.
 */
import { subtitleKind } from '../../../../../../shared/contracts/media/subtitles.mjs';
import { toWebVtt, decodeSubtitleBytes } from '../../../../../../__capabilities/content-catalog/server/domain/services/subtitleWebVtt.mjs';
import { parseSrt } from './subtitleWords.mjs';

const streamsOf = (part, type) => (Array.isArray(part?.Stream) ? part.Stream : []).filter((s) => Number(s?.streamType) === type);
const lang = (s) => String(s?.languageCode ?? s?.language ?? '').toLowerCase();
/** English by code (`en`, `eng`, `en-US`, `en_GB`) or by name (`English`). */
export const isEnglish = (l) => {
  const v = String(l ?? '').toLowerCase();
  return v === 'english' || /^(en|eng)([-_].*)?$/.test(v);
};
/**
 * A Plex stream flag. The JSON API sends real booleans (what PlexAdapter and playerFeatures read);
 * an XML-shaped payload sends "1"/"0", and "0" must not count as set.
 */
export const plexFlag = (v) => v === true || v === 1 || v === '1' || v === 'true';

/** The selected audio stream's language code, else the first audio stream's, else null. */
export function audioLanguageOf(part) {
  const audio = streamsOf(part, 2);
  const s = audio.find((a) => plexFlag(a.selected)) || audio[0];
  return s ? (lang(s) || null) : null;
}

/** The part's usable text subtitle streams, best first. */
export function pickSubtitleStreams(part, { audioLanguage } = {}) {
  const subs = streamsOf(part, 3);
  const text = subs.filter((s) => subtitleKind(s.codec) === 'text' && !plexFlag(s.forced));
  if (!text.length) return { streams: [], reason: subs.length ? 'picture-only' : 'none' };
  const want = String(audioLanguage ?? '').toLowerCase();
  const rank = (s) => {
    const l = lang(s);
    if (want && l === want) return 0;
    if (isEnglish(l)) return 1;
    return 2;
  };
  const streams = text.map((s, i) => ({
    id: s.id, language: lang(s) || null, codec: String(s.codec).toLowerCase(),
    label: s.displayTitle || s.extendedDisplayTitle || s.title || null,
    forced: false, hearingImpaired: plexFlag(s.hearingImpaired), external: !!s.key, i,
  })).sort((a, b) => rank(a) - rank(b) || a.hearingImpaired - b.hearingImpaired || (b.external - a.external) || a.i - b.i)
    .map(({ i, ...s }) => s);
  return { streams, reason: null };
}

/**
 * Subtitle bytes or text -> [{ start, end, text }] sorted by start, empty text dropped.
 * Lowercased like `parseSrt`; `keepCase: true` keeps the subtitle's own case (what Jev and a
 * parent read as evidence).
 */
export function subtitleLines(bytes, codecHint, { keepCase = false } = {}) {
  const text = typeof bytes === 'string' ? bytes : decodeSubtitleBytes(bytes);
  const { vtt } = toWebVtt(text, codecHint);
  return parseSrt(vtt, { keepCase }).filter((l) => l.text).sort((a, b) => a.start - b.start);
}

/** Does the stream's clock fit this copy of the film? An unknown runtime fits. */
export function clockCheck(lines, runtimeSec) {
  const lastEnd = (lines || []).reduce((m, l) => Math.max(m, Number(l.end) || 0), 0);
  // A stream with no lines has nothing to read, whatever the film's length.
  if (!(lines || []).length) return { fits: false, reason: 'no-lines', lastEnd };
  const rt = Number(runtimeSec);
  if (!(rt > 0)) return { fits: true, reason: null, lastEnd };
  if (lastEnd > rt + 60) return { fits: false, reason: 'runs-past', lastEnd };
  if (lastEnd < rt / 2) return { fits: false, reason: 'ends-early', lastEnd };
  return { fits: true, reason: null, lastEnd };
}

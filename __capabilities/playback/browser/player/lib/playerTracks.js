// frontend/src/modules/Player/lib/playerTracks.js
//
// The Player's side of subtitles and audio language (RQ-STEER-14): what the
// current item offers, what to ask the stream mint for, and what a person's
// choice means for the next episode. Pure functions; the Player calls them
// only for an item whose owner opted in (trackPolicy.js).
import {
  plexTracksFromMetadata, trackPreferenceKey, selectionForPreference, preferenceFromSelection,
  plexStreamParams, withStreamParams, splitSubtitleDelivery, SUBTITLES_OFF,
} from '@shared-contracts/media/playerFeatures.mjs';
import { plexSubtitleSidecarUrl, subtitleDelivery } from '@shared-contracts/media/subtitles.mjs';

const PLEX_STREAM_URL = /\/api\/v1\/proxy\/plex\/stream\/\d+/;
const PLEX_RATING_KEY = /\/api\/v1\/proxy\/plex\/stream\/(\d+)/;

const contentIdOf = (info) => info?.contentId ?? info?.id ?? info?.assetId ?? null;
const metadataOf = (info) => info?.metadata ?? null;

/** The show/item key a choice for this item is remembered under. */
export function preferenceKeyFor(info) {
  return trackPreferenceKey({ contentId: contentIdOf(info), metadata: metadataOf(info), type: info?.type });
}

/** Plex tracks for a resolved item, or null when it has none (or is not Plex). */
export function plexTracksFor(info) {
  if (!info || !PLEX_STREAM_URL.test(info.mediaUrl ?? '')) return null;
  return plexTracksFromMetadata(metadataOf(info));
}

/**
 * The sidecar to draw for a TEXT subtitle track of a Plex item:
 * `{ contentId, streamId, url, label, language, codec }`, or null.
 */
export function sidecarFor(info, track) {
  if (!track || subtitleDelivery(track) !== 'sidecar') return null;
  const ratingKey = PLEX_RATING_KEY.exec(info?.mediaUrl ?? '')?.[1] ?? null;
  const url = plexSubtitleSidecarUrl(ratingKey, track.id);
  if (!url) return null;
  return {
    contentId: contentIdOf(info),
    streamId: track.id,
    url,
    label: track.label ?? null,
    language: track.language ?? null,
    codec: track.codec ?? null,
  };
}

/**
 * Apply a choice to a resolved item before it renders: the remembered one,
 * with `explicit` (what a person just chose on THIS item, by stream id)
 * overriding it — so the stream they picked is the stream that plays, even
 * when two tracks share a language and name. Audio and an image subtitle go
 * on the mint; a text subtitle becomes a sidecar and leaves the mint alone.
 * `burnSubtitle` burns a text subtitle after its sidecar failed to load.
 * Returns the item unchanged unless something applies.
 * @returns {{ info: Object, applied: Object|null, sidecar: Object|null }}
 */
export function applyRememberedTracks(info, getPreference, { explicit = null, burnSubtitle = false } = {}) {
  const tracks = plexTracksFor(info);
  if (!tracks) return { info, applied: null, sidecar: null };
  const remembered = typeof getPreference === 'function'
    ? selectionForPreference(tracks, getPreference(preferenceKeyFor(info)))
    : null;
  let selection = explicit ? { ...(remembered ?? {}), ...explicit } : remembered;
  // "Off" only needs the mint when Plex itself has a subtitle selected.
  if (selection?.subtitle === SUBTITLES_OFF && !tracks.selected.subtitle) {
    const { subtitle, ...rest } = selection;
    selection = Object.keys(rest).length ? rest : null;
  }
  const { mint, sidecar: track } = splitSubtitleDelivery(tracks, selection);
  // `burnSubtitle`: the sidecar failed to load on this item; burn it instead.
  const sidecar = burnSubtitle ? null : sidecarFor(info, track);
  // A text subtitle whose sidecar cannot be addressed falls back to the burn.
  const mintSelection = track && !sidecar ? { ...(mint ?? {}), subtitle: track.id } : mint;
  const params = plexStreamParams(mintSelection);
  return {
    info: params ? { ...info, mediaUrl: withStreamParams(info.mediaUrl, params) } : info,
    applied: params ? mintSelection : null,
    sidecar,
  };
}

/**
 * The published track state for the current item: Plex metadata (with the
 * applied choice overriding the file's default), else the engine's own list.
 */
export function trackStateFor(info, { applied = null, engine = null, sidecar = null } = {}) {
  const plex = plexTracksFor(info);
  let base = plex;
  if (!base && engine) {
    try { base = engine.list(); } catch { base = null; }
  }
  if (!base) return null;
  const selected = { ...base.selected };
  if (plex) {
    // A Plex subtitle shows only when this mint burned it in (or the Player
    // draws it as a sidecar): Plex's own
    // "selected" flag on the file says nothing about what is on screen.
    // A sidecar the Player is drawing for this item counts as shown too.
    const drawn = sidecar && sidecar.contentId === contentIdOf(info) ? sidecar.streamId : null;
    selected.subtitle = drawn ?? (applied?.subtitle && applied.subtitle !== SUBTITLES_OFF ? applied.subtitle : null);
    // Audio: what THIS stream was minted with (the applied choice), else the
    // account's selection a transcode honours. The mint restores the account's
    // selection right after the decision (PlexAdapter), so Plex's own flag is
    // never evidence of what a choice made here is playing.
    if (applied?.audio) selected.audio = applied.audio;
  }
  return {
    contentId: contentIdOf(info),
    source: base.source,
    audio: base.audio,
    subtitles: base.subtitles,
    selected,
  };
}

/** Is `selection` something this item can do? Returns an error code or null. */
export function checkSelection(state, selection = {}) {
  if (!state) return 'NO_TRACKS';
  if (selection.audio != null && !state.audio.some((t) => t.id === selection.audio)) return 'UNKNOWN_TRACK';
  if (selection.subtitle != null && selection.subtitle !== SUBTITLES_OFF
    && !state.subtitles.some((t) => t.id === selection.subtitle)) return 'UNKNOWN_TRACK';
  return null;
}

/** The preference to remember after a choice (merged with what was there). */
export function rememberSelection(info, state, selection, getPreference, setPreference) {
  const key = preferenceKeyFor(info);
  if (!key || typeof setPreference !== 'function') return null;
  const previous = typeof getPreference === 'function' ? getPreference(key) : null;
  const next = preferenceFromSelection(state, selection, previous);
  setPreference(key, next);
  return { key, preference: next };
}

export { SUBTITLES_OFF };

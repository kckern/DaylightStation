/** Explicit public surface; implementation remains owner-private. */
export { PlaybackSessionRegistry } from "./runtime/PlaybackSessionRegistry.mjs";
export { ReportPlaybackSession } from "./application/ReportPlaybackSession.mjs";
// A stored progress stamp as ISO 8601 with a zone's offset (household recent rows' lastPlayedAt).
export { stampIso } from "./domain/stampEpoch.mjs";

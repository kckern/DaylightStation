/**
 * Plays sent to a playback-hub speaker (`speaker-<lane colour>`): what the
 * hub can play, and the plain words for a refused play. Shared by the
 * backend's speaker load (HubSpeakerLoad) and the Media app's copy (castCopy),
 * so a person never reads a reason code.
 *
 * Refusal codes are the hub's skip reasons plus the backend's own:
 *   hub (agreed 2026-12-01): unknown_target, session_ended, not_allowed,
 *     not_playing, released, failed; older hubs: contention, unreachable,
 *     not-found, invalid-target
 *   backend: not-set-up, unsupported-source, no-queue, no-handoff, handoff-unsupported,
 *     nothing-to-play, invalid-request, not-applied
 * A skip's own `message` (a sentence naming the speaker) wins over these.
 */

export const HUB_SPEAKER_ID_PREFIX = 'speaker-';

const REFUSAL_TEXT = Object.freeze({
  unknown_target: "The playback hub doesn't know this speaker",
  session_ended: "The speaker's session ended before it could play",
  not_allowed: "The speaker isn't allowed to play this now",
  not_playing: "The speaker isn't playing",
  released: 'The playback hub has let go of this speaker',
  failed: "The speaker couldn't start",
  contention: 'The speaker is busy with another request',
  unreachable: "Couldn't reach the playback hub",
  'not-set-up': 'The playback hub is not set up',
  'unsupported-source': "This can't play on a speaker",
  'no-queue': 'A speaker plays one thing at a time: it has no queue to add to',
  'no-handoff': "A speaker can't take over a session: send it something to play",
  'handoff-unsupported': "A speaker can only take over an album or playlist from Plex: send it something to play",
  'nothing-to-play': 'Nothing a speaker can play was sent',
  'invalid-request': "The play request couldn't be read",
  'not-applied': "The playback hub didn't take it",
});

// Older hubs' names for the same refusals.
const ALIASES = Object.freeze({ 'not-found': 'unknown_target', 'invalid-target': 'unknown_target' });

/** The refusal code for a hub skip reason (older names folded in). */
export function speakerRefusalCode(reason) {
  if (typeof reason !== 'string' || !reason) return 'not-applied';
  const code = ALIASES[reason] ?? reason;
  return REFUSAL_TEXT[code] ? code : 'not-applied';
}

/** Plain words for a refusal code, or null for an unknown one. */
export function speakerRefusalText(code) {
  if (typeof code !== 'string') return null;
  return REFUSAL_TEXT[ALIASES[code] ?? code] ?? null;
}

/**
 * The hub resolves a queue as `<queue_base><id>`, and its queue base is the
 * Plex queue route (`/api/v1/queue/plex/`; `resolve_queue_url` in
 * `_extensions/playback-hub/playback-hub.sh`). So it can play a Plex rating
 * key and nothing else. Answers `plex:<key>`, or null when it cannot play it.
 */
export function hubPlayableContentId(contentId) {
  if (typeof contentId !== 'string') return null;
  const m = /^(?:plex:)?(\d+)$/.exec(contentId.trim());
  return m ? `plex:${m[1]}` : null;
}

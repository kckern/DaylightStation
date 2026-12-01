// __capabilities/content-catalog/server/domain/text/textMetadata.mjs
// The metadata a text item carries in every answer (spec 4.1, 9 B4). Pure.
import { canonicalTextId, textKindOf } from './textIds.mjs';
import { talkByline } from './textBlocks.mjs';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];
const CONFERENCE_FOLDER = /^[a-z]+(\d{4})(\d{2})$/i;

/**
 * "October 2025" from a talk id's conference folder (`talk:ldsgc/ldsgc202510/12`,
 * `talk:ldsgc202510/13`), or null when the id has no dated conference folder.
 * Read from the id because `_getTalk` takes its parentTitle from the first segment,
 * which for a three-segment id is the series ("ldsgc"), not the conference.
 */
function conferenceFromId(id) {
  const local = canonicalTextId(id).replace(/^talk:/, '');
  const parts = local.split('/');
  const m = parts.length > 1 ? CONFERENCE_FOLDER.exec(parts[parts.length - 2]) : null;
  if (!m) return null;
  const month = MONTHS[Number(m[2]) - 1];
  return month ? `${month} ${m[1]}` : null;
}

/**
 * The fields to spread last into a playable text item's metadata:
 * `textKind` always; a talk adds `picture: true`, `speaker` (the byline), `office` (the
 * " • …" part of the speaker line, when present), `conference`
 * and `session` (only when the data names one); scripture adds `reference`.
 * Answers `{}` for anything that is not a text item. Call it for playable items only,
 * never for containers (textKindOf answers for containers too).
 *
 * @param {string} id - the item's id (canonical or legacy form)
 * @param {Object} [meta] - the item's metadata so far
 * @param {string|null} [title] - the item's title (a scripture chapter's reference)
 */
export function textMetadata(id, meta = {}, title = null) {
  const kind = textKindOf(id);
  if (!kind) return {};
  if (kind === 'talk') {
    const { byline: speaker, office } = meta.speaker ? talkByline(meta.speaker) : { byline: null, office: null };
    const conference = conferenceFromId(id) || meta.parentTitle || null;
    return {
      textKind: 'talk',
      picture: true,
      ...(speaker ? { speaker } : {}),
      ...(office ? { office } : {}),
      ...(conference ? { conference } : {}),
      ...(meta.session ? { session: meta.session } : {}),
    };
  }
  if (kind === 'scripture') {
    const reference = meta.reference || title;
    return { textKind: 'scripture', ...(reference ? { reference } : {}) };
  }
  return { textKind: kind };
}

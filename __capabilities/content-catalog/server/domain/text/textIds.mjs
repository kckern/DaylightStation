// __capabilities/content-catalog/server/domain/text/textIds.mjs
// One id per text item and its kind (plan decision P1; spec 4.1, 9 B7).
// Pure: no file reads. Ids that are not text pass through unchanged.

/**
 * Conference items that are not talks (owner: left out of the phone's conference
 * page, the conference queue and search; they still play by id). The index has no
 * type field, so the title is the only signal. Compared case-insensitively.
 */
export const NON_TALK_TITLE_PREFIXES = Object.freeze([
  'sustaining of',
  'the church audit',
  'church auditing',
  'statistical report',
]);

/** Whole titles (not prefixes) of non-talk items, e.g. a session introduction (ldsgc202510 #19). */
export const NON_TALK_TITLES = Object.freeze(['introduction']);

export function isNonTalkTitle(title) {
  const t = String(title ?? '').trim().toLowerCase();
  if (!t) return false;
  return NON_TALK_TITLES.includes(t) || NON_TALK_TITLE_PREFIXES.some(p => t.startsWith(p));
}

/** `<conference>/<n>`: a conference folder (letters + YYYYMM) and a talk, no series. */
const SHORT_TALK = /^([a-z]+)\d{6}\/[^/]+$/;

function split(id) {
  const s = String(id ?? '');
  const i = s.indexOf(':');
  return i < 0 ? [s, ''] : [s.slice(0, i), s.slice(i + 1)];
}

/**
 * The canonical id of a text item (decision P1):
 *   scripture `readalong:scripture/...`, talk `talk:...`, poem `readalong:poetry/...`,
 *   hymn `singalong:hymn/<n>` (number without leading zeros).
 * Legacy forms (`readalong:talks/…`, `talk:<conf>/<n>`, `scripture:`, `poem:`, `hymn:`) map onto these.
 * Anything else (Primary, sacred, Plex, …) is returned unchanged.
 */
export function canonicalTextId(id) {
  const [src, local] = split(id);
  if (src === 'readalong' && local.startsWith('talks/')) return canonicalTextId(`talk:${local.slice('talks/'.length)}`);
  if (src === 'talk') {
    // A talk id from before talks moved under a series folder: "ldsgc202510/26" is
    // "ldsgc/ldsgc202510/26" (the series is the conference's letter prefix).
    const short = SHORT_TALK.exec(local);
    if (short) return `talk:${short[1]}/${local}`;
  }
  if (src === 'hymn' && /^\d+$/.test(local)) return `singalong:hymn/${Number(local)}`;
  if (src === 'singalong' && /^hymn\/\d+$/.test(local)) return `singalong:hymn/${Number(local.slice('hymn/'.length))}`;
  if (src === 'poem' && local) return `readalong:poetry/${local}`;
  if (src === 'scripture' && local) return `readalong:scripture/${local}`;
  return String(id ?? '');
}

/** scripture | talk | poem | hymn, or null for anything else (Primary and sacred songs included). */
export function textKindOf(id) {
  const [src, local] = split(canonicalTextId(id));
  if (src === 'talk' && local) return 'talk';
  if (src === 'readalong' && local.startsWith('scripture/')) return 'scripture';
  if (src === 'readalong' && local.startsWith('poetry/')) return 'poem';
  if (src === 'singalong' && local.startsWith('hymn/')) return 'hymn';
  return null;
}

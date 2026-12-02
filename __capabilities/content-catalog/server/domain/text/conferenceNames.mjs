// __capabilities/content-catalog/server/domain/text/conferenceNames.mjs
// The names of a conference folder (`ldsgc202510`): one month table for every caller.
// Pure.

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];

/** A dated conference folder: series letters + YYYYMM. */
const CONFERENCE_FOLDER = /^([a-z]+)(\d{4})(\d{2})$/i;

/** Series names by folder prefix; an unknown prefix is named by itself. */
export const CONFERENCE_SERIES_TITLES = Object.freeze({
  ldsgc: 'General Conference',
  ldswc: "Women's Conference",
});

/** The series a talk's conference line leaves unsaid ("October 2025" is General Conference). */
const IMPLIED_SERIES = 'ldsgc';

function parse(folderId) {
  const m = CONFERENCE_FOLDER.exec(String(folderId ?? ''));
  if (!m) return null;
  const month = MONTHS[Number(m[3]) - 1];
  if (!month) return null;
  const prefix = m[1].toLowerCase();
  return { prefix, series: CONFERENCE_SERIES_TITLES[prefix] || m[1], when: `${month} ${m[2]}` };
}

/**
 * The whole title of a conference folder: "General Conference October 2025",
 * "Women's Conference May 2025". An undated folder answers itself; nothing answers null.
 */
export function conferenceTitle(folderId) {
  if (!folderId) return null;
  const c = parse(folderId);
  return c ? `${c.series} ${c.when}` : String(folderId);
}

/**
 * A talk's conference as the phone shows it (metadata.conference, a browse row):
 * General Conference is the month alone ("October 2025"); another series keeps its
 * name ("Women's Conference May 2025"). Null for an undated folder.
 */
export function conferenceLabel(folderId) {
  const c = parse(folderId);
  if (!c) return null;
  return c.prefix === IMPLIED_SERIES ? c.when : `${c.series} ${c.when}`;
}

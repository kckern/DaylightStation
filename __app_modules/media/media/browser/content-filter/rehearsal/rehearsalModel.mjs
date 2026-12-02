/**
 * Pure rules for the Media remote's content-filter TV rehearsal: list the
 * film's filtered parts, jump the TV a few seconds before each, flag bad timing.
 */

export const LEAD_SEC = 4;

export function rehearsalRows(review) {
  return (review?.rows || [])
    .filter((r) => r.acts !== false)
    .slice()
    .sort((a, b) => (a.in - b.in) || (a.out - b.out));
}

export function jumpTarget(row) {
  return Math.max(0, row.in - LEAD_SEC);
}

export function nextRow(rows, currentId) {
  if (currentId == null) return rows[0] || null;
  const i = rows.findIndex((r) => r.id === currentId);
  if (i < 0) return null;
  return rows[i + 1] || null;
}

export function passedOut(row, position) {
  return position >= row.out;
}

export function copyState(review, filter) {
  const part = filter?.part ?? null;
  if (part == null) return 'unconfirmed';
  const want = review?.copyPart ?? null;
  if (want != null && want !== part) return 'mismatch';
  return 'match';
}

export function flagBlock(review, { signedIn, copy }) {
  if (!review?.audit?.fresh) return 'The list is being rebuilt';
  const status = review?.job?.status;
  if (status === 'queued' || status === 'running') return 'A refine is running';
  if (copy === 'mismatch') return 'This screen is playing a different copy; times may not line up';
  if (!signedIn) return 'Sign in to flag';
  return null;
}

export function rowFlag(row) {
  const v = row?.verdict;
  if (!v || v.verdict !== 'redo') return null;
  return v.source === 'rehearsal' ? 'tv' : 'redo';
}

const bare = (id) => (typeof id === 'string' ? id.replace(/^plex:/, '') : id);

export function shouldShow(snapshot) {
  const f = snapshot?.filter;
  if (f?.on !== true) return false;
  const cur = snapshot?.currentItem?.contentId;
  if (cur == null || f.contentId == null) return false;
  return bare(f.contentId) === bare(cur);
}

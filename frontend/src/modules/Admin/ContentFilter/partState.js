import { plays } from './reviewScope.js';
import { timingState } from './partVisuals.jsx';

/**
 * Where a part stands, in one word, said once (the card's state chip and the list's status share it).
 * key: refining | plays | open | kept | ignored | lets-play | redo; tone: busy | quiet | neutral | done | warn.
 * `doubt` is the timing worry a refine left (timingState is unsure), in words; it rides after the
 * state ("Not reviewed · Word not found") and turns an open or redo part's tone to `warn`. A part
 * that is kept or let play stays `done`: the grown-up has ruled.
 */
export function partState(row, { refining = null } = {}) {
  const t = timingState(row);
  const doubt = t?.unsure ? (t.word.startsWith('Timing unsure') ? 'timing unsure' : t.word) : null;
  const v = row?.verdict?.verdict || (row?.reviewed ? 'approve' : null);
  const say = (key, text, tone, ruled = false) => ({
    key, text: doubt ? `${text} · ${doubt}` : text, tone: doubt && !ruled ? 'warn' : tone, doubt,
  });
  if (refining) return { key: 'refining', text: refining, tone: 'busy', doubt: null };
  if (v === 'approve') return say('kept', 'Kept filtered', 'done', true);
  if (v === 'remove' || row?.why === 'removed') return say('lets-play', 'Lets play', 'done', true);
  if (v === 'ignore') return say('ignored', 'Ignored', 'done', true);
  if (v === 'redo') return say('redo', row.verdict?.reason ? `Redo: ${row.verdict.reason}` : 'Redo', 'warn');
  if (plays(row)) return { key: 'plays', text: 'Plays', tone: 'quiet', doubt: null };
  return say('open', 'Not reviewed', 'neutral');
}

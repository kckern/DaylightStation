/**
 * learnerAssist — per-learner help on the Learn drill (`sheetmusic.learners.<id>`).
 *
 * The drill draws its keyboard for every learner (owner, 2026-11-28): dark while
 * the take goes well, and on a miss the wrong key shows red with the owed key(s)
 * pulsing beside it (`after-wrong`, the default). The Silver check lights nothing.
 * A learner's entry may set `keyboardHints: always` (light the next key on every
 * take) or `never` (no keyboard at all). A child who is just starting does not know where
 * a printed note lives on the keys yet, and needs to see both at once.
 *
 *   sheetmusic:
 *     learners:
 *       <user id>:
 *         collection: files:docs/sheet-music/<folder>  # their track: the score grid opens on this tab
 *         keyboardHints: always                         # light the next key on every take, the check included
 *         wrongNoteGhosts: false                        # no translucent notehead at the wrong pitch (on by default on free note steps)
 *
 * The rhythm step stays dark whatever is set: it is pitch-free, so there is no
 * key to light. The played-note ghost is on by default on free note steps and off
 * on the Silver check, the rhythm step and timed steps (wrongNoteGhostsFor);
 * `wrongNoteGhosts: true` keeps it on every pitched step, `false` turns it off.
 */

const HINTS = new Set(['always', 'after-wrong', 'never']);

/** The learner's entry, by trimmed, case-folded id; null when they have none. */
function entryFor(learners, userId) {
  if (!learners || typeof learners !== 'object' || typeof userId !== 'string' || !userId.trim()) return null;
  const wanted = userId.trim().toLowerCase();
  const key = Object.keys(learners).find((id) => id.trim().toLowerCase() === wanted);
  const entry = key == null ? null : learners[key];
  return entry && typeof entry === 'object' ? entry : null;
}

/**
 * @param {object|null|undefined} learners `sheetmusic.learners` from piano.yml.
 * @param {string|null|undefined} userId The player.
 * @returns {{collection: string|null, keyboardHints: 'always'|'after-wrong'|'never'|null, wrongNoteGhosts: boolean|null}}
 *   `wrongNoteGhosts` null means the learner set nothing: the step decides (wrongNoteGhostsFor).
 */
export function resolveLearnerAssist(learners, userId) {
  const entry = entryFor(learners, userId);
  return {
    collection: typeof entry?.collection === 'string' && entry.collection.trim() ? entry.collection.trim() : null,
    keyboardHints: HINTS.has(entry?.keyboardHints) ? entry.keyboardHints : null,
    wrongNoteGhosts: typeof entry?.wrongNoteGhosts === 'boolean' ? entry.wrongNoteGhosts : null,
  };
}

/**
 * The drill keyboard's hint policy for one take.
 * @param {{keyboardHints?: string|null}|null} assist resolveLearnerAssist's answer.
 * @param {{rhythm?: boolean, check?: boolean, regression?: 'first'|'later'|null}} take `check` is the Silver check
 *   (assist: 'none'). `regression` is a no-beat step-back's take (R1): 'first' for its first take today, which lights
 *   the key before any mistake (the child just lost the notes); 'later' eases back to the default. A learner's own
 *   `keyboardHints` still wins, and the Silver check stays dark.
 */
export function keyboardHintPolicyFor(assist, { rhythm = false, check = false, regression = null } = {}) {
  if (rhythm) return 'never';
  if (assist?.keyboardHints) return assist.keyboardHints;
  if (check) return 'never';
  return regression === 'first' ? 'always' : 'after-wrong';
}

/**
 * Whether the drill draws the played-note ghost on the staff for one take.
 * @param {{wrongNoteGhosts?: boolean|null}|null} assist resolveLearnerAssist's answer.
 * @param {{mode?: string, rhythm?: boolean, check?: boolean}} take `mode` is the rung's ('free' | 'cued').
 */
export function wrongNoteGhostsFor(assist, { mode = 'free', rhythm = false, check = false } = {}) {
  if (rhythm) return false;
  if (typeof assist?.wrongNoteGhosts === 'boolean') return assist.wrongNoteGhosts;
  return mode === 'free' && !check;
}

export default resolveLearnerAssist;

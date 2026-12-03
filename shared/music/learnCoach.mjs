/** Versioned, deterministic teaching policy. No clocks, IO, MIDI or React. */
import { freshnessOf, lapsed, normalizeFreshness, refreshed } from './learnFreshness.mjs';

export { FRESH_INTERVALS, FRESHNESS_DEFAULTS, normalizeFreshness } from './learnFreshness.mjs';
export const COACH_VERSION = 1;
const PITCH = Object.freeze({ completeness: 1, cleanliness: 0.8 });
const TIMED = Object.freeze({ ...PITCH, placement: 0.8 });
export const CERTIFICATION_DEFAULTS = Object.freeze({
  // Silver bars by unit size (2026-12-02): the smallest units error-free, bigger ones more permissive, and an
  // allowance so nobody is walled in. `passage` is one passage (Bronze), `pair` a join of two passages, `wide`
  // any other join (the final one included). `stepPasses` and `stallSeconds` stay flat. The allowance opens after 3 failed
  // checks in a day (was 5 until 2026-12-02); a unit whose bar is 1.0 also gets the "Almost on your own" step (`nearlyStep`).
  silver: Object.freeze({ stepPasses: 1, stallSeconds: 30,
    passage: Object.freeze({ cleanliness: 1, checkPasses: 2, allowance: Object.freeze({ after: 3, cleanliness: 0.95 }) }),
    pair: Object.freeze({ cleanliness: 1, checkPasses: 1, allowance: Object.freeze({ after: 3, cleanliness: 0.95 }) }),
    wide: Object.freeze({ cleanliness: 0.9, checkPasses: 1, allowance: null }) }),
  // When an uncertified passage counts as partway: `both-hands` (each hand alone, or the
  // hands together), `together` (the hands together only) or `first-step` (any note step).
  flower: Object.freeze({ after: 'both-hands' }),
  // An untouched passage or join opens on its hints-off check (test out first); false walks the hands first.
  testOutFirst: true,
  // CONSOLIDATION (`sheetmusic.learn.certification.goldHoldOvernight`, owner 2026-12-01): true holds the Gold lap's Gold
  // steps until the household day after the piece got Silver; false (the default) recommends Gold the same evening.
  goldHoldOvernight: false,
});
export const FLOWER_AFTER = Object.freeze(['both-hands', 'together', 'first-step']);

/**
 * WHERE A NEW PIECE OPENS, PER LEARNER (Stage 6, Task 19): the learner's own `certification` layer from their
 * `sheetmusic.learners.<id>` entry (looked up by trimmed, case-folded id, as `learnerAssist.js` and the home desk read it),
 * today only `testOutFirst` (a boolean; anything else is no layer). False opens an untouched passage on its hands steps,
 * true on its hints-off check. The durable PianoChallenge profile is not read: it names a game-gate repertoire level
 * (`startLevel`), which says nothing about reading a score or the hands together. Returns `{ testOutFirst }` or null.
 */
export function learnerCertification(learners, userId) {
  if (!learners || typeof learners !== 'object' || typeof userId !== 'string' || !userId.trim()) return null;
  const wanted = userId.trim().toLowerCase();
  const key = Object.keys(learners).find((id) => id.trim().toLowerCase() === wanted);
  const value = key == null ? undefined : learners[key]?.testOutFirst;
  return typeof value === 'boolean' ? { testOutFirst: value } : null;
}
const LEGACY_STEP_PASSES = 6;
/**
 * Due reviews recommended in one sitting (a household day), the reviews already played that day counted (owner,
 * 2026-12-01). The queue is `projection.dueReviews`; it replaced the whole-piece retention run (`RETENTION_DAYS`).
 */
export const REVIEWS_PER_SITTING = 2;
/** A cued take under this completeness is a notes problem, not a timing one: step back to free play, not a slower beat. */
export const NO_BEAT_COMPLETENESS = 0.6;
/**
 * The Gold ladder's speeds (2026-11-23 late night): the timed steps' tempos, ascending, the last 100, and a floor
 * in beats per minute that lifts any rung that would be slower. Household `sheetmusic.learn.goldTempos` and
 * `minBpm`, with a per-piece override. Was 30·50·75·100 (and 60/80 before that); earned keys at any old speed
 * still prove every rung at or below it.
 */
export const GOLD_LADDER_DEFAULTS = Object.freeze({ tempos: Object.freeze([50, 70, 85, 100]), minBpm: 60 });
/** The tempo of the rhythm step (pitch-free, X noteheads): score tempo, stepped down by the slower-beat recovery. */
export const RHYTHM_TEMPO = 100;
/** Ladder shape a saved state was written under: 2 = each hand with the beat at 50% (2026-11-22). */
const LADDER_REVISION = 3;
const ONE_HAND_BEAT = /^timed-\d+-(rh|lh)$/;
const MAX_POLICY_PASSES = 20;
/**
 * How far a missed step can shrink: the way into the hard bar, the hard bar
 * alone, then one hand of it. Was 2 until 2026-11, which stopped one short of
 * the hand a learner was missing.
 */
export const MAX_DRILL_DEPTH = 3;
const wholeIn = (value, fallback) => (Number.isInteger(value) && value >= 1 && value <= MAX_POLICY_PASSES ? value : fallback);

/** YAML-defined certification policy, with every invalid value replaced by its default. */
/** A Gold ladder config with anything invalid replaced by its default: tempos ascending, 1–100, the last 100. */
export function normalizeGoldLadder(raw) {
  const tempos = Array.isArray(raw?.tempos) && raw.tempos.length > 0 && raw.tempos.every((value) => Number.isFinite(value) && value >= 1 && value <= 100)
    && raw.tempos.every((value, index) => index === 0 || value > raw.tempos[index - 1]) && raw.tempos.at(-1) === 100
    ? Object.freeze([...raw.tempos]) : GOLD_LADDER_DEFAULTS.tempos;
  const minBpm = Number.isFinite(raw?.minBpm) && raw.minBpm > 0 && raw.minBpm <= 240 ? raw.minBpm : GOLD_LADDER_DEFAULTS.minBpm;
  return Object.freeze({ tempos, minBpm });
}

/** A rung the floor lifted is merged into the next one when it lands closer to it than this (percentage points). */
export const LIFTED_MERGE_POINTS = 10;

/**
 * The speeds a piece's timed steps run at: the configured tempos, each lifted to the floor (`minBpm` at the
 * score's opening tempo), whole percents, duplicates dropped. A lifted rung that lands within
 * `LIFTED_MERGE_POINTS` of the next kept rung is merged into it, so the ladder never shows near-duplicate
 * speeds (84 and 85 at a 72 bpm score keep 85); the last rung, 100, is never dropped. Configured rungs the
 * floor did not touch are kept as configured. A piece with no known tempo keeps the tempos.
 */
export function goldTemposFor(ladder, tempoMap = []) {
  const { tempos, minBpm } = normalizeGoldLadder(ladder);
  const bpm = tempoMap?.[0]?.bpm;
  const floor = Number.isFinite(bpm) && bpm > 0 ? Math.min(100, Math.ceil((minBpm * 100) / bpm)) : 0;
  const rungs = tempos.map((value) => ({ value: Math.min(100, Math.max(Math.round(value), floor)), lifted: Math.round(value) < floor }));
  const kept = [];
  for (const rung of [...rungs].reverse()) {
    const next = kept[0];
    if (next != null && (rung.value >= next || (rung.lifted && next - rung.value < LIFTED_MERGE_POINTS))) continue;
    kept.unshift(rung.value);
  }
  return kept;
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const barOf = (value, fallback) => (Number.isFinite(value) && value > 0 && value <= 1 ? value : fallback);
/** One unit kind's Silver bar, every invalid value replaced by its default; `allowance` is `{ after, cleanliness }` or null. */
function normalizeSilverBar(raw, fallback, flat = null) {
  const own = isRecord(raw) ? raw : {};
  const source = flat ?? {};
  const allowance = own.allowance === null ? null
    : isRecord(own.allowance) ? { after: wholeIn(own.allowance.after, fallback.allowance?.after ?? 3), cleanliness: barOf(own.allowance.cleanliness, fallback.allowance?.cleanliness ?? 0.95) }
      : fallback.allowance ? { ...fallback.allowance } : null;
  return { cleanliness: barOf(own.cleanliness ?? source.cleanliness, fallback.cleanliness), checkPasses: wholeIn(own.checkPasses ?? source.checkPasses, fallback.checkPasses), allowance };
}

export function normalizeCertification(raw) {
  const silver = isRecord(raw?.silver) ? raw.silver : {};
  const fallback = CERTIFICATION_DEFAULTS.silver;
  // The old flat `silver.cleanliness` and `silver.checkPasses` feed the widest units only, and only while `wide` is absent.
  const flat = isRecord(silver.wide) ? null : { cleanliness: silver.cleanliness, checkPasses: silver.checkPasses };
  return { silver: {
    stepPasses: wholeIn(silver.stepPasses, fallback.stepPasses),
    passage: normalizeSilverBar(silver.passage, fallback.passage),
    pair: normalizeSilverBar(silver.pair, fallback.pair),
    wide: normalizeSilverBar(silver.wide, fallback.wide, flat),
    stallSeconds: Number.isFinite(silver.stallSeconds) && silver.stallSeconds >= 5 && silver.stallSeconds <= 600 ? silver.stallSeconds : fallback.stallSeconds,
  }, flower: { after: FLOWER_AFTER.includes(raw?.flower?.after) ? raw.flower.after : CERTIFICATION_DEFAULTS.flower.after },
  testOutFirst: typeof raw?.testOutFirst === 'boolean' ? raw.testOutFirst : CERTIFICATION_DEFAULTS.testOutFirst,
  goldHoldOvernight: typeof raw?.goldHoldOvernight === 'boolean' ? raw.goldHoldOvernight : CERTIFICATION_DEFAULTS.goldHoldOvernight };
}

const partsOf = (parts = []) => [...new Set(parts)].sort((a, b) => {
  const order = (part) => part === 'rh' ? 0 : part === 'lh' ? 1 : 2;
  return order(a) - order(b) || a.localeCompare(b);
});
const fingerprintOf = (value) => typeof value === 'string' ? value : value?.contentSha256;
const sameParts = (a, b) => JSON.stringify(partsOf(a)) === JSON.stringify(partsOf(b));
const sameRange = (a, b) => a?.start === b?.start && a?.end === b?.end;
const canonical = (value) => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])])) : value;

export function coachTaskKey(task) {
  // The Silver check is identified without its criteria, so a policy change keeps earned Silver.
  // The rhythm rung has its own key: a pass with no pitch asked must never be credited to the real timed step.
  const rhythmTag = task.rhythm ? [['rhythm']] : [];
  // A step down to a join's half has its own key too: it is practice, never the half's own steps.
  const stepDownTag = task.stepDown ? [['step-down', task.stepDown]] : [];
  // The no-beat step-down has its own key: it is practice and must never be counted as the free Silver steps it resembles.
  const noBeatTag = task.reason === 'no-beat' ? [['no-beat']] : [];
  // The R4 warm-up has its own key too: a free play-through before Gold, it proves nothing.
  const warmUpTag = task.reason === 'warm-up' ? [['warm-up']] : [];
  // The R5 hands warm-up too, one per hand: a free take of one hand before rejoining them, it proves nothing.
  const handsWarmUpTag = task.reason === 'hands-warm-up' ? [['hands-warm-up', partsOf(task.parts)[0]]] : [];
  // The optional From memory step (Stage 6) has its own key too: it is the mastery step's take with the music hidden, never mastery.
  const memoryTag = task.hideNotation === true ? [['memory']] : [];
  if (task.assist === 'none') return JSON.stringify(['silver-check', task.scoreId, task.fingerprint, task.range.start, task.range.end, partsOf(task.parts)]);
  return JSON.stringify([task.scoreId, task.fingerprint, task.range.start, task.range.end,
    partsOf(task.parts), task.mode, task.mode === 'free' ? null : task.tempoPercent, canonical(task.criteria),
    ...(task.authoredStage != null ? [[task.authoredSeries, task.authoredStage]] : []), ...rhythmTag, ...stepDownTag, ...noBeatTag, ...warmUpTag, ...handsWarmUpTag, ...memoryTag]);
}

export function makeCoachTask(plan, spec) {
  const task = {
    scoreId: plan.scoreId, fingerprint: plan.fingerprint, passageId: spec.passageId,
    skill: spec.skill, label: spec.label, parts: partsOf(spec.parts),
    range: { ...spec.range }, mode: spec.mode ?? 'free', tempoPercent: spec.mode === 'free' ? null : spec.tempoPercent ?? 60,
    criteria: { ...(spec.mode === 'cued' ? TIMED : PITCH), ...spec.criteria },
    required: spec.required ?? null, consecutive: spec.consecutive === true,
    completes: spec.completes === true, mastery: spec.mastery === true,
    ...(spec.authoredStage != null ? { authoredSeries: spec.authoredSeries, authoredStage: spec.authoredStage, legacySkill: spec.legacySkill, legacyRequired: spec.legacyRequired } : {}),
    depth: spec.depth ?? 0, ...(spec.parent ? { parent: spec.parent } : {}),
    ...(spec.track ? { track: spec.track } : {}), ...(spec.assist ? { assist: spec.assist } : {}),
    ...(spec.stallSeconds ? { stallSeconds: spec.stallSeconds } : {}),
    ...(spec.authoredStage == null && spec.legacyRequired != null ? { legacyRequired: spec.legacyRequired } : {}),
    ...(spec.review ? { review: true } : {}), ...(spec.source ? { source: spec.source } : {}),
    ...(spec.reason ? { reason: spec.reason } : {}), ...(spec.rhythm ? { rhythm: true } : {}),
    // The Silver check's unit size and allowance (`silverBarProgress`); never part of its key.
    ...(spec.unitKind ? { unitKind: spec.unitKind } : {}), ...(spec.allowance ? { allowance: { after: spec.allowance.after, cleanliness: spec.allowance.cleanliness } } : {}),
    ...(spec.stepDown ? { stepDown: String(spec.stepDown) } : {}), ...(spec.leadIn ? { leadIn: true } : {}),
    // The From memory step (Stage 6): notation and lit keys hidden, optional (never needed for any certificate).
    ...(spec.hideNotation === true ? { hideNotation: true, optional: true } : {}),
    // A take played at a tempo the child CHOSE: faster than its step asks, or (the rhythm step only, a
    // warm-up that must never wall a child) slower. The step's own tempo is kept beside the played one,
    // never in the key. See `chosenTempo` and the test-out in applyCoachEvent.
    ...(spec.mode !== 'free' && Number.isFinite(spec.stepTempoPercent) && Number.isFinite(spec.tempoPercent) && spec.stepTempoPercent > 0
      && (spec.stepTempoPercent < spec.tempoPercent || (spec.rhythm && spec.stepTempoPercent > spec.tempoPercent)) ? { stepTempoPercent: spec.stepTempoPercent } : {}),
  };
  return { ...task, key: coachTaskKey(task) };
}

/** The optional From memory step (Stage 6, Task 18). */
export const isMemoryTask = (task) => task?.hideNotation === true;

/**
 * FROM MEMORY (Stage 6, Task 18; the Melodics "remove the helpers" rung): one optional step after a unit's score-tempo Gold,
 * the mastery step's take with the notation hidden and no lit keys (the count-in and click still play), judged as the mastery
 * step is. It is NO plan step: not in `segment.tasks` or `plan.tasks`, so no ladder, certificate, Gold lap or payout sees it.
 * A unit with no mastery step (the final join) has none.
 */
function memoryStep(plan, mastery) {
  if (!mastery) return null;
  return makeCoachTask(plan, { passageId: mastery.passageId, skill: 'memory', label: 'From memory', parts: mastery.parts, range: mastery.range,
    mode: 'cued', tempoPercent: 100, criteria: mastery.criteria, track: 'gold', hideNotation: true, depth: 0 });
}


/**
 * The merge tree of joins over a piece's passages, in order: adjacent pairs, then
 * pairs of pairs; an odd unit out carries up to the next level. Returned in
 * post-order (a join comes after everything under it); the top join is `final`.
 * A piece of one passage has none. Pure: reads only each passage's id and bars.
 */
export function buildJoinTree(passages = []) {
  let level = passages.map((passage) => ({ id: passage.id, inMeasure: passage.inMeasure, outMeasure: passage.outMeasure,
    playableParts: partsOf(passage.playableParts), printedMeasures: passage.printedMeasures, first: passage.id, last: passage.id, passages: [passage.id] }));
  const joins = [];
  while (level.length > 1) {
    const next = [];
    for (let at = 0; at < level.length; at += 2) {
      const left = level[at]; const right = level[at + 1];
      if (!right) { next.push(left); continue; }
      const join = { id: `join:${left.first}:${right.last}`, kind: 'join', final: false,
        inMeasure: left.inMeasure, outMeasure: right.outMeasure, playableParts: partsOf([...left.playableParts, ...right.playableParts]),
        printedMeasures: [left.printedMeasures?.[0], right.printedMeasures?.[1]].every((value) => value != null) ? [left.printedMeasures[0], right.printedMeasures[1]] : undefined,
        members: [left.id, right.id], memberPassages: [...left.passages, ...right.passages],
        seam: { left: left.outMeasure, right: right.inMeasure }, first: left.first, last: right.last, passages: [...left.passages, ...right.passages] };
      joins.push(join); next.push(join);
    }
    level = next;
  }
  if (joins.length) joins.at(-1).final = true;
  return joins.map(({ first, last, passages: _passages, ...join }) => join);
}

/** Every unit under a join, in play order: its passages and joins, then the join itself. */
function playOrder(id, byId) {
  const unit = byId.get(id);
  return unit?.kind === 'join' ? [...unit.members.flatMap((member) => playOrder(member, byId)), id] : [id];
}

export function createCoachPlan({ scoreId, fingerprint, segments = [], authoredLadder = false, tempoMap = [], criteria = {}, certification, goldLadder, freshness }) {
  const content = fingerprintOf(fingerprint);
  if (!scoreId || !content) throw new Error('Coaching requires a score and content fingerprint');
  const policy = normalizeCertification(certification);
  const ladderPolicy = normalizeGoldLadder(goldLadder);
  // The timed steps' speeds, read by every consumer from the plan (never hard-coded): the ladder, recovery, the strip.
  const goldTempos = goldTemposFor(ladderPolicy, tempoMap);
  // Freshness (`sheetmusic.learn.freshness`): drawn only (Stage 3); its rollout day seeds certificates earned before it.
  const plan = { version: COACH_VERSION, scoreId, fingerprint: content, authoredLadder, tempoMap, criteria: { ...criteria }, certification: policy,
    goldLadder: ladderPolicy, goldTempos, freshness: normalizeFreshness(freshness), segments: [], tasks: [] };
  const noteStep = { track: 'silver', required: policy.silver.stepPasses, legacyRequired: LEGACY_STEP_PASSES };
  // "ALMOST ON YOUR OWN" (2026-12-02, owner): between the note steps (80% clean) and a check with no wrong key at all, one free
  // step at 95% with the notes still shown, so the jump to the check is not 80% to 100% at once. Only a unit whose Silver bar
  // is 1.0 (a passage, a pair; never a wide join); authored ladders are left alone. Its own key (its criteria), no assist.
  // When the note steps already ask 95% or more, the step would repeat `together` (the same key) or be easier than it: none.
  const nearlyStep = (bar, parts) => (bar.cleanliness === 1 && (criteria.cleanliness ?? PITCH.cleanliness) < 0.95 ? [{ skill: 'nearly', label: 'Almost on your own', parts, mode: 'free', ...noteStep,
    criteria: { completeness: 1, cleanliness: 0.95 } }] : []);
  // Joins are derived, never input: a plan handed back to this function (the kiosk posts its plan to the
  // server, which rebuilds it) must not turn its own joins into passages.
  for (const segment of segments.filter((item) => item.kind !== 'join' && !String(item.id).startsWith('join:'))) {
    const parts = partsOf(segment.playableParts);
    if (!parts.length || !Number.isInteger(segment.inMeasure) || segment.outMeasure < segment.inMeasure) continue;
    const range = { start: segment.inMeasure, end: segment.outMeasure };
    const authored = authoredLadder || segment.authoredLadder === true;
    const specs = authored ? (segment.ladder ?? []).flatMap((rung) => {
      const percents = Array.from({ length: rung.sets }, (_, index) => rung.tempoPercents?.[index] ?? rung.tempoPercent);
      const staged = rung.mode !== 'free' && percents.some((percent) => percent !== percents[0]);
      const groups = staged ? percents.reduce((all, percent, index) => {
        if (all.at(-1)?.percent === percent) { all.at(-1).sets += 1; all.at(-1).end = index; }
        else all.push({ percent, start: index, end: index, sets: 1 });
        return all;
      }, []) : [{ percent: rung.tempoPercent, start: 0, end: rung.sets - 1, sets: rung.sets }];
      return groups.map((group, index) => ({
        track: 'silver', skill: staged ? `${rung.id}:set-${group.start + 1}` : rung.id, label: rung.label, parts: rung.effectiveParts ?? rung.parts,
        mode: rung.mode, tempoPercent: group.percent, criteria: rung.criteria,
        required: group.sets * rung.reps, consecutive: rung.consecutive,
        ...(staged ? { authoredSeries: rung.id, authoredStage: group.start, legacySkill: rung.id, legacyRequired: (group.end + 1) * rung.reps } : {}),
        completes: rung.completes === 'passage' && index === groups.length - 1,
        mastery: rung.mode === 'cued' && group.percent === 100 && sameParts(rung.effectiveParts ?? rung.parts, parts)
          && rung.completes === 'passage' && index === groups.length - 1,
      }));
    }) : [
      ...(parts.length > 1 ? parts.map((part) => ({ skill: part === 'rh' ? 'right' : part === 'lh' ? 'left' : `notes-${part}`,
        label: part === 'rh' ? 'Find the right-hand notes' : part === 'lh' ? 'Find the left-hand notes' : 'Find these notes', parts: [part], mode: 'free', ...noteStep })) : []),
      { skill: parts.length > 1 ? 'together' : 'notes', label: parts.length > 1 ? 'Join the hands' : 'Find the notes', parts, mode: 'free', ...noteStep },
      ...nearlyStep(policy.silver.passage, parts),
      { skill: 'silver', label: 'Play it on your own', parts, mode: 'free', track: 'silver', assist: 'none', required: policy.silver.passage.checkPasses, stallSeconds: policy.silver.stallSeconds,
        criteria: { completeness: 1, cleanliness: policy.silver.passage.cleanliness }, unitKind: 'passage', allowance: policy.silver.passage.allowance },
      // The rhythm alone first (any key, X noteheads, a woodblock), at score tempo: tapping is easier than
      // playing, and two timing misses step it down through the slower-beat recovery.
      { skill: 'rhythm', label: 'Tap the rhythm', parts, mode: 'cued', tempoPercent: RHYTHM_TEMPO, track: 'gold', rhythm: true },
      // Each hand with the beat before both (2026-11-22), at the first speed only. The first timed take opens on
      // the free-running beat loop (`leadIn`): what the retired "Settle into a beat" step used to be.
      ...(parts.length > 1 ? parts.filter((part) => part === 'rh' || part === 'lh').map((part) => ({
        track: 'gold', skill: `timed-${goldTempos[0]}-${part}`, label: part === 'rh' ? 'Right hand with the beat' : 'Left hand with the beat',
        parts: [part], mode: 'cued', tempoPercent: goldTempos[0] })) : []),
      ...goldTempos.map((tempoPercent) => ({ track: 'gold', skill: tempoPercent === 100 ? 'mastery' : `timed-${tempoPercent}`,
        label: tempoPercent === 100 ? 'Play at score tempo' : 'Play with the beat', parts, mode: 'cued', tempoPercent,
        mastery: tempoPercent === 100, completes: tempoPercent === 100 })),
    ].map((spec, index, all) => (index === all.findIndex((item) => item.track === 'gold' && item.mode === 'cued' && !item.rhythm) ? { ...spec, leadIn: true } : spec));
    const tasks = specs.filter((spec) => spec.parts?.length && spec.parts.every((part) => parts.includes(part)))
      .map((spec) => makeCoachTask(plan, { ...spec, criteria: { ...criteria, ...spec.criteria }, passageId: segment.id, range }));
    const demonstration = tasks.find((task) => task.mastery) ?? makeCoachTask(plan, {
      passageId: segment.id, skill: 'optional-mastery', label: 'Play at score tempo', range, parts,
      mode: 'cued', tempoPercent: 100, criteria, mastery: true, source: 'demonstration',
    });
    plan.segments.push({ ...segment, authoredLadder: authored, tasks, demonstration, memory: memoryStep(plan, tasks.find((task) => task.mastery)) });
    plan.tasks.push(...tasks, ...(tasks.includes(demonstration) ? [] : [demonstration]));
  }
  const joins = authoredLadder ? [] : buildJoinTree(plan.segments.filter((segment) => !segment.authoredLadder));
  if (joins.length === 0) return plan;
  const joinSegments = joins.map((join) => {
    const range = { start: join.inMeasure, end: join.outMeasure };
    const parts = join.playableParts;
    // A join of two passages is a pair; every other join, and the final one always, is wide.
    const joinKind = join.final ? 'wide' : (join.memberPassages?.length === 2 ? 'pair' : 'wide');
    const joinBar = policy.silver[joinKind];
    const specs = [
      ...(parts.length > 1 ? parts.map((part) => ({ skill: part === 'rh' ? 'right' : part === 'lh' ? 'left' : `notes-${part}`,
        label: part === 'rh' ? 'Find the right-hand notes' : part === 'lh' ? 'Find the left-hand notes' : 'Find these notes', parts: [part], mode: 'free', ...noteStep })) : []),
      { skill: parts.length > 1 ? 'together' : 'notes', label: parts.length > 1 ? 'Join the hands' : 'Find the notes', parts, mode: 'free', ...noteStep },
      ...(joinKind === 'wide' ? [] : nearlyStep(joinBar, parts)),
      { skill: 'silver', label: 'Play it on your own', parts, mode: 'free', track: 'silver', assist: 'none', required: joinBar.checkPasses, stallSeconds: policy.silver.stallSeconds,
        criteria: { completeness: 1, cleanliness: joinBar.cleanliness }, unitKind: joinKind, allowance: joinBar.allowance },
      // A join's Gold is the whole span played in time, both hands, at the ladder's speeds (never the rhythm
      // or one-hand rungs, which the passages under it already earned). Test out at score tempo first.
      // The final join has none: its timed play is Polish.
      ...(join.final ? [] : goldTempos).map((tempoPercent) => ({ track: 'gold', skill: tempoPercent === 100 ? 'mastery' : `timed-${tempoPercent}`,
        label: tempoPercent === 100 ? 'Play at score tempo' : 'Play with the beat', parts, mode: 'cued', tempoPercent,
        mastery: tempoPercent === 100, completes: tempoPercent === 100 })),
    ];
    const tasks = specs.map((spec) => makeCoachTask(plan, { ...spec, criteria: { ...criteria, ...spec.criteria }, passageId: join.id, range }));
    plan.tasks.push(...tasks);
    return { ...join, authoredLadder: false, tasks, demonstration: tasks.find((task) => task.mastery) ?? null, memory: memoryStep(plan, tasks.find((task) => task.mastery)) };
  });
  const byId = new Map([...plan.segments, ...joinSegments].map((segment) => [segment.id, segment]));
  const order = playOrder(joinSegments.at(-1).id, byId);
  const placed = new Set(order);
  plan.segments = [...order.map((id) => byId.get(id)), ...plan.segments.filter((segment) => !placed.has(segment.id))];
  return plan;
}

function stateFor(plan, state) {
  if (state?.version === COACH_VERSION && state.fingerprint === plan.fingerprint && state.scoreId === plan.scoreId) return state;
  return { version: COACH_VERSION, scoreId: plan.scoreId, fingerprint: plan.fingerprint, revision: 0,
    achievements: {}, counts: {}, evidence: [], reviews: {}, resume: null };
}

function validTask(plan, task) {
  const segment = plan.segments.find((item) => item.id === task?.passageId);
  return segment && task.scoreId === plan.scoreId && task.fingerprint === plan.fingerprint
    && Number.isInteger(task.range?.start) && Number.isInteger(task.range?.end)
    && task.range.start >= segment.inMeasure && task.range.end <= segment.outMeasure && task.range.end >= task.range.start
    && task.parts?.length && task.parts.every((part) => segment.playableParts.includes(part))
    && (task.assist == null || task.assist === 'none')
    && ['free', 'metronome', 'cued'].includes(task.mode)
    && (task.mode === 'free' || (Number.isFinite(task.tempoPercent) && task.tempoPercent > 0 && task.tempoPercent <= 100))
    && (task.depth ?? 0) <= MAX_DRILL_DEPTH;
}

function receivedInput(result) {
  return ['matched_notes', 'wrong_notes', 'offbeat_notes', 'early_notes', 'late_notes'].some((name) => result?.diagnostics?.[name] > 0);
}

function assessable(result, task) {
  if (result?.status !== 'completed' || result.validity === 'invalid' || !(result.diagnostics?.expected_notes > 0) || !receivedInput(result)) return false;
  return !(task.mode === 'cued' && task.parts.length > 1 && result.rubric?.version === '2'
    && result.inputContractVersion !== 'onsets-v1');
}

function passedFor(result, task) {
  return Object.entries(task.criteria).every(([criterion, threshold]) => Number.isFinite(result.criteria?.[criterion])
    && (result.criteria[criterion] >= threshold || greenTakeWaives(result, task, criterion)));
}

/**
 * GREEN MEANS PASS, HERE TOO. A cued Learn take whose every note landed inside its window (none off-beat, no
 * wrong key) passes its timing under the placement bar on every step but Mastery (`policy.inWindowPasses`,
 * assessmentAttempt.js, 2026-11-28). The engine records that as a passed verdict naming no placement
 * failure, and the coach reads it the same way: judging placement against the bar a second time refused a
 * pass the run had already taken, and the office screen sat on the finished take with no way on
 * (2026-11-29). Mastery (Gold) keeps the bar, so a green take never tests a Mastery step out.
 */
function greenTakeWaives(result, task, criterion) {
  if (criterion !== 'placement' || task.mode !== 'cued' || task.mastery || isMemoryTask(task)) return false;
  const verdict = result?.verdict;
  return verdict?.passed === true && Array.isArray(verdict.failed_criteria) && !verdict.failed_criteria.includes('placement');
}

function canProve(actual, wanted) {
  // A take with no pitch asked proves only its own rhythm step, and the real steps are proved only by real takes.
  if (Boolean(actual.rhythm) !== Boolean(wanted.rhythm)) return false;
  if (!sameRange(actual.range, wanted.range) || !sameParts(actual.parts, wanted.parts)) return false;
  if (wanted.assist === 'none' && actual.assist !== 'none') return false;
  if (wanted.mode === 'free') return true;
  // The rhythm step is a warm-up, not a speed rung (a rhythm pass at any speed keeps it, `carryGold`): a passing
  // pitch-free take over its bars and hands proves it at any tempo, so "Try a little slower" clears it.
  if (wanted.rhythm) return actual.mode === 'cued';
  if (wanted.mode === 'metronome') return actual.mode === 'metronome' || actual.mode === 'cued';
  return actual.mode === 'cued' && actual.tempoPercent >= wanted.tempoPercent;
}

const BAR_EPSILON = 1e-9;

/**
 * Where a unit stands on its Silver bar (2026-12-02), from additive saved state (never from the capped evidence):
 * `state.silverBar[unit] = { clean, allowed, lastDay }` counts checks that reached the bar (`clean`) or were counted
 * under the allowance (`allowed`); `state.silverFails[unit] = { dayKey, count }` counts failed checks per day. The
 * allowance opens once the unit's failed checks today reached `allowance.after`. `task` is the plan's Silver check.
 */
export function silverBarProgress(task, state, dayKey = null) {
  const unit = task.passageId;
  const saved = state?.silverBar?.[unit] ?? {};
  const failed = state?.silverFails?.[unit];
  const fails = dayKey && failed?.dayKey === dayKey ? failed.count : 0;
  const allowance = task.allowance ?? null;
  const kind = task.unitKind ?? 'wide';
  const clean = saved.clean ?? 0; const allowed = saved.allowed ?? 0; const need = task.required ?? 1;
  const allowanceOpen = Boolean(allowance) && fails >= allowance.after;
  // An allowance take counts only while it moves the unit toward met: one of a passage's checks must be fully clean.
  const room = kind === 'pair' ? allowed < need : allowed < need - 1;
  return { unit, kind, bar: task.criteria?.cleanliness ?? 1, completeness: task.criteria?.completeness ?? 1, need, clean, allowed, fails,
    allowance, allowanceOpen, allowanceUsable: allowanceOpen && room, allowanceBar: allowance?.cleanliness ?? null,
    met: silverBarCounts(kind, need, clean, allowed) };
}
// Passage and wide units need a fully clean check among their passes; a pair may be met by the allowance alone.
const silverBarCounts = (kind, need, clean, allowed) => clean + allowed >= need && (kind === 'pair' || clean >= 1);
export const silverBarMet = (state, task) => silverBarProgress(task, state).met;

/**
 * What one judged Silver check does to its unit's bar: `counted` is 'clean' (reached the bar), 'allowed' (under the
 * allowance, which was open before this take) or null; `met` is whether the unit's bar is met afterwards.
 */
export function silverBarTake(progress, result) {
  const completeness = result?.criteria?.completeness; const cleanliness = result?.criteria?.cleanliness;
  const complete = Number.isFinite(completeness) && completeness >= progress.completeness - BAR_EPSILON;
  const reached = complete && Number.isFinite(cleanliness) && cleanliness >= progress.bar - BAR_EPSILON;
  const inAllowance = complete && progress.allowanceOpen && Number.isFinite(cleanliness) && cleanliness >= progress.allowanceBar - BAR_EPSILON;
  const counted = reached ? 'clean' : inAllowance && progress.allowanceUsable ? 'allowed' : null;
  // Close, but the allowance cannot help any more: neither a count nor a failed check, and the next one must be clean.
  const close = !counted && inAllowance;
  const clean = progress.clean + (counted === 'clean' ? 1 : 0); const allowed = progress.allowed + (counted === 'allowed' ? 1 : 0);
  return { cleanliness: Number.isFinite(cleanliness) ? cleanliness : null, counted, close, clean, allowed,
    met: silverBarCounts(progress.kind, progress.need, clean, allowed), allowanceOpen: progress.allowanceOpen };
}

function ready(state, task) {
  if (state.achievements[task.key]) return true;
  if (task.assist === 'none' && task.unitKind && !task.review) return silverBarMet(state, task);
  if (task.required != null) {
    const count = state.counts[task.key];
    return (task.consecutive ? count?.streak : count?.passes) >= task.required;
  }
  return state.evidence.filter((event) => event.eligible.includes(task.key)).slice(-3)
    .filter((event) => event.passedCredits.includes(task.key)).length >= 2;
}

function legacyReady(legacy, segment, task) {
  const passage = legacy?.learn?.passages?.[segment.id];
  if (passage?.complete || passage?.testedOut) return true;
  const id = task.legacySkill ?? (task.skill === 'timed-50' ? 'timed' : task.skill);
  const aliases = task.skill === 'notes' ? [task.parts[0] === 'lh' ? 'left' : 'right', 'together'] : [id];
  const oldRequired = task.legacyRequired ?? task.required ?? ({ timed: 3, mastery: 3, 'test-out': 3 }[id] ?? 6);
  return aliases.some((alias) => (passage?.rungs?.[alias]?.passCount ?? 0) >= oldRequired);
}

export const isGoldWork = (task) => task.mode !== 'free' && task.track !== 'silver';

/**
 * Whether an uncertified passage is partway there, by the plan's `flower.after`
 * policy. The note steps are the Silver steps before the hints-off check: each
 * hand alone and the whole passage. A one-part passage has only the whole.
 */
function partway(plan, segment, skills) {
  const steps = skills.filter((skill) => skill.track === 'silver' && skill.assist !== 'none');
  const whole = steps.filter((skill) => sameParts(skill.parts, segment.playableParts));
  const alone = steps.filter((skill) => !whole.includes(skill));
  const after = plan.certification?.flower?.after ?? CERTIFICATION_DEFAULTS.flower.after;
  if (after === 'first-step') return steps.some((skill) => skill.ready);
  if (whole.some((skill) => skill.ready)) return true;
  return after === 'both-hands' && alone.length > 0 && alone.every((skill) => skill.ready);
}

/**
 * One projected passage as every surface shows it: not started (`todo`), `learning`
 * (partway, by the flower policy) with its Silver steps counted, `silver` or `gold`. The home desk and the
 * sheet-music rail both read this, so they cannot disagree.
 */
export function passageProgress(segment) {
  const steps = (segment.skills ?? []).filter((skill) => skill.track === 'silver');
  const done = steps.filter((skill) => skill.ready).length;
  const state = segment.certification?.gold ? 'gold' : segment.certification?.silver ? 'silver' : segment.flower ? 'learning' : 'todo';
  return { id: segment.id, start: segment.inMeasure, end: segment.outMeasure, state, steps: { done, total: steps.length } };
}
const certificate = (achievement, provenance) => ({ at: achievement?.at ?? null, provenance });

/**
 * A generated Gold step the child has already proven, at its bars and parts, at an equal or
 * faster tempo: a later (faster) step of the ladder is ready, or an earned achievement covers it.
 * The achievement can belong to a step the ladder no longer has (the old 80%), so a change of
 * tempos never takes back a rung. A beat step is proven by any beat or cued work; a cued step
 * by cued work only. Mutates the projected `skills` in place.
 */
function carryGold(state, skills) {
  const earned = Object.keys(state.achievements).map((key) => { try { return JSON.parse(key); } catch { return null; } })
    .filter((key) => Array.isArray(key) && key[0] !== 'silver-check' && !(Array.isArray(key.at(-1)) && ['rhythm', 'step-down'].includes(key.at(-1)[0])))
    .map(([scoreId, fingerprint, start, end, parts, mode, tempoPercent]) => ({ scoreId, fingerprint, range: { start, end }, parts, mode, tempoPercent }));
  const covers = (proof, task) => proof.scoreId === task.scoreId && proof.fingerprint === task.fingerprint
    && sameRange(proof.range, task.range) && task.parts.every((part) => proof.parts.includes(part))
    && (proof.mode === 'cued' || (task.mode === 'metronome' && proof.mode === 'metronome'))
    && Number.isFinite(proof.tempoPercent) && proof.tempoPercent >= task.tempoPercent;
  // The rhythm step moved from 50% to score tempo (2026-11-23): a rhythm pass at any speed keeps it.
  const rhythmEarned = Object.keys(state.achievements).map((key) => { try { return JSON.parse(key); } catch { return null; } })
    .filter((key) => Array.isArray(key) && Array.isArray(key.at(-1)) && key.at(-1)[0] === 'rhythm')
    .map(([scoreId, fingerprint, start, end, parts]) => ({ scoreId, fingerprint, range: { start, end }, parts }));
  for (const skill of skills) {
    if (skill.ready || !skill.rhythm) continue;
    if (rhythmEarned.some((proof) => proof.scoreId === skill.scoreId && proof.fingerprint === skill.fingerprint && sameRange(proof.range, skill.range) && sameParts(proof.parts, skill.parts))) {
      Object.assign(skill, { ready: true, provenance: skill.provenance ?? 'demonstrated' });
    }
  }
  let faster = null;
  for (const skill of [...skills].reverse()) {
    if (skill.track !== 'gold' || (skill.mode !== 'cued' && skill.mode !== 'metronome')) continue;
    if (!skill.ready) {
      const proof = (faster && covers(faster, skill) ? faster : null) ?? earned.find((key) => covers(key, skill));
      if (proof) Object.assign(skill, { ready: true, provenance: skill.provenance ?? proof.provenance ?? 'demonstrated' });
    }
    if (skill.ready && skill.mode === 'cued' && !skill.rhythm && (!faster || skill.tempoPercent > faster.tempoPercent)) faster = skill;
  }
}

/**
 * A generated note step the child has already proven by playing more of it: a ready note
 * step at the same bars whose parts include this step's parts. "Together" covers each hand
 * alone. Readiness only; no achievement is written, and the Silver check (the only way to
 * Silver) still has to be played. Mutates the projected `skills` in place.
 */
function carrySilver(skills) {
  const notes = skills.filter((skill) => skill.track === 'silver' && skill.assist !== 'none' && skill.mode === 'free');
  for (const skill of notes) {
    if (skill.ready) continue;
    const proof = notes.find((other) => other !== skill && other.ready && sameRange(other.range, skill.range)
      && other.parts.length > skill.parts.length && skill.parts.every((part) => other.parts.includes(part)));
    if (proof) Object.assign(skill, { ready: true, provenance: skill.provenance ?? 'demonstrated' });
  }
}

/** What a Silver check asks, in a child's words, once Silver was earned under an older bar and Gold waits on the new one. */
export const silverBarWords = (kind) => (kind === 'wide' ? 'Play it once more to open Gold' : 'Play it with no wrong notes to open Gold');

function segmentProjection(plan, state, legacy, segment, dayKey = null) {
  const masteredAt = [segment.demonstration].filter(Boolean).filter((task) => task.mastery).map((task) => state.achievements[task.key]).find(Boolean);
  const old = legacy?.learn?.passages?.[segment.id];
  const legacyComplete = old?.complete === true || old?.testedOut === true;
  const legacyMastered = legacyComplete && !segment.authoredLadder;
  const mastered = Boolean(masteredAt || legacyMastered);
  const goldTask = segment.tasks.find((task) => task.mastery);
  const goldEarned = goldTask ? state.achievements[goldTask.key] : null;
  const gold = goldEarned ? certificate(goldEarned, goldEarned.provenance ?? 'demonstrated')
    : legacyComplete && goldTask ? certificate(null, 'legacy') : null;
  const silverTask = segment.tasks.find((task) => task.assist === 'none');
  const silverEarned = silverTask && (state.achievements[silverTask.key] || ready(state, silverTask));
  let silver = silverEarned ? certificate(state.achievements[silverTask.key], 'check')
    : gold ? certificate(gold, gold.provenance === 'legacy' ? 'legacy' : 'gold')
      : legacyComplete ? certificate(null, 'legacy') : null;
  // Silver earned by a check under an older (looser) bar keeps its coin, but Gold waits until the unit's bar is met.
  const barTask = segment.tasks.find((task) => task.assist === 'none' && task.unitKind);
  const bar = barTask ? silverBarProgress(barTask, state, dayKey) : null;
  const gated = Boolean(bar && silverEarned && !gold && !bar.met && segment.tasks.some((task) => task.track === 'gold'));
  const skills = segment.tasks.map((task) => {
    const inherited = legacyReady(legacy, segment, task);
    const certified = Boolean(silver) && task.track === 'silver';
    if (task === barTask) {
      // While the allowance is open the take is judged at its (lower) threshold, so the kiosk's verdict agrees with the count.
      const criteria = bar.allowanceUsable ? { ...task.criteria, cleanliness: Math.min(bar.bar, bar.allowanceBar) } : task.criteria;
      if (gated) return { ...task, criteria, ready: false, provenance: null, successes: state.counts[task.key]?.passes ?? 0, reason: 'silver-bar', label: silverBarWords(bar.kind) };
      return { ...task, criteria, ready: (mastered && !segment.authoredLadder) || certified || ready(state, task) || inherited,
        provenance: state.achievements[task.key]?.provenance ?? (inherited ? 'legacy' : mastered || certified ? 'demonstrated' : null),
        successes: state.counts[task.key]?.passes ?? 0 };
    }
    return { ...task, ready: (mastered && !segment.authoredLadder) || certified || ready(state, task) || inherited,
      provenance: state.achievements[task.key]?.provenance ?? (inherited ? 'legacy' : mastered || certified ? 'demonstrated' : null),
      successes: state.counts[task.key]?.passes ?? 0 };
  });
  if (!segment.authoredLadder) { carrySilver(skills); carryGold(state, skills); }
  const completed = skills.find((task) => task.completes && task.ready);
  if (!silver && segment.authoredLadder && completed) silver = certificate(state.achievements[completed.key], 'demonstrated');
  return { ...segment, skills, flower: !silver && partway(plan, segment, skills), mastered, complete: legacyComplete || (!segment.authoredLadder && mastered) || Boolean(completed),
    masteredAt: masteredAt?.at ?? null, certification: { silver, gold }, silverBar: bar ? { ...bar, gated } : null, silverGated: gated };
}

/** The task or any ancestor is Gold work: a no-beat step of a Gold take (free, so not Gold work itself) lives in the Gold slot. */
const goldLineage = (task) => { for (let cur = task; cur; cur = cur.parent) if (isGoldWork(cur)) return true; return false; };
/** The step a task belongs to (itself, or the root a drill came from) is a review. */
const reviewRoot = (task) => { let at = task; while (at?.parent) at = at.parent; return Boolean(at?.review); };
/** The task or any ancestor is the no-beat step: practice at any depth, it proves nothing. */
const noBeatLineage = (task) => { for (let cur = task; cur; cur = cur.parent) if (cur.reason === 'no-beat') return true; return false; };

/** A unit waiting on its Silver bar is never walled on a check: two checks missed in a row today offer "come back later". */
function checksMissedTwiceToday(state, segment, dayKey) {
  const recent = state.evidence.filter((item) => item.task.passageId === segment.id && item.task.assist === 'none' && !item.task.review).slice(-2);
  return Boolean(dayKey) && recent.length === 2 && recent.every((item) => item.dayKey === dayKey && !item.passedCredits.includes(item.task.key));
}

function missedTwice(state, segment) {
  // No-beat takes are Gold practice, not Silver misses: leave them out so they never offer "come back later".
  const recent = state.evidence.filter((item) => item.task.passageId === segment.id && !isGoldWork(item.task) && !noBeatLineage(item.task)).slice(-2);
  return recent.length === 2 && recent.every((item) => !item.passedCredits.includes(item.task.key));
}

/**
 * A saved generated-ladder Gold step (not a recovery drill, an authored ladder
 * or an explicit review) at a tempo the passage's current ladder has no step
 * for. The ladder was 60/80/100 until 2026-11; a child saved on `timed-80`
 * would otherwise resume it forever, since it is not a plan task.
 */
function offLadderGoldStep(segment, task) {
  if (task.review || task.parent || task.track !== 'gold' || !segment || segment.authoredLadder) return false;
  return !segment.tasks.some((step) => step.track === 'gold' && step.mode === task.mode && step.tempoPercent === task.tempoPercent && sameParts(step.parts, task.parts));
}

function liveResume(plan, segments, task) {
  if (!validTask(plan, task)) return null;
  const canonical = plan.tasks.find((item) => item.key === task.key);
  const parent = segments.find((item) => item.id === task.passageId);
  if (!canonical && offLadderGoldStep(plan.segments.find((item) => item.id === task.passageId), task)) return null;
  return task.review || !canonical || !parent?.skills.find((item) => item.key === canonical.key)?.ready ? task : null;
}

/**
 * A Gold resume SAVED BEFORE the ladder gained each hand with the beat at 50%
 * (2026-11-22, `LADDER_REVISION` 2) that sits past one of those steps the child
 * has never tried. Without this, a child saved partway through both hands at 50%
 * resumes it and never meets the steps built for them. States written since carry
 * `ladder: 2`, so a child who now taps a later set keeps that choice.
 */
function bypassesUntriedGoldStep(segments, state, task) {
  if (!task || task.review || task.track !== 'gold') return false;
  let root = task;
  while (root.parent) root = root.parent;
  const segment = segments.find((item) => item.id === root.passageId);
  if (!segment || segment.authoredLadder) return false;
  const at = segment.skills.findIndex((skill) => skill.key === root.key);
  if (at < 0) return false;
  const tried = (key) => state.counts?.[key] != null
    || state.evidence.some((item) => item.task?.key === key || item.eligible?.includes(key));
  return segment.skills.slice(0, at).some((skill) => ONE_HAND_BEAT.test(skill.skill) && !skill.ready && !tried(skill.key));
}

/**
 * The certificate freshness reads for a projected unit: its Gold if it has one, else its Silver, with the household
 * day of the achievement that earned it when there is one (`{ at, dayKey }`), else null.
 */
function freshCertificate(state, segment) {
  const gold = segment.certification.gold;
  const coin = gold ?? segment.certification.silver;
  if (!coin) return null;
  const task = gold ? segment.tasks.find((item) => item.mastery) : segment.tasks.find((item) => item.assist === 'none');
  return { at: coin.at ?? null, dayKey: (task && state.achievements[task.key]?.dayKey) || null };
}
const unitFreshness = (plan, state, segment, dayKey) => freshnessOf({ certificate: freshCertificate(state, segment), entry: state.retention?.[segment.id] ?? null,
  dayKey, id: segment.id, rolloutDay: plan.freshness?.rolloutDay });

/**
 * How many units a review touched on `dayKey` in one piece's state: a refresh or a lapse writes `retention[unit].lastDay`.
 * The household cap (REVIEWS_PER_SITTING) is counted across every piece, so the home desk and the kiosk add these up.
 */
export function reviewsPlayedOn(state, dayKey) {
  if (!dayKey || !state?.retention) return 0;
  return Object.values(state.retention).filter((entry) => entry?.lastDay === dayKey).length;
}

/**
 * LISTEN FIRST (2026-12-02, owner): the coach plays the bars before the child plays them (the kiosk's Listen, started with no
 * touch) when the hands join on a passage still read note by note. Over five days the child's median response was 1.5-2.4 s
 * per note on joined-hands steps, and he pressed Listen himself four times in a row. A joined-hands step is `together`, the
 * "Almost on your own" step (`nearly`) or the Silver check (`silver`), at depth 0 and never a Gold step (a drill is a
 * shrunken take of one, with its own reason).
 *
 * The evidence is the passage's depth-0 takes of ANY of the three joined-hands steps, not the step's own (final review,
 * 2026-12-02): hands that joined quickly on `together` do not need the Silver check played to them. With no such take at
 * all, the hands are joining here for the first time: listen first. Otherwise the newest of them that timed its notes
 * (`result.diagnostics.response_median_ms`) decides: LISTEN_FIRST_MEDIAN_MS or more a note listens first. Takes with none
 * timed say the hands have joined here before and nothing says they read slowly: no.
 *
 * Never when the unit already holds the step's certificate (`segment.certification`, Silver for these steps): the held clean
 * check, a "Practice Bronze" replay. Never on a review (`task.review`: freshness reviews and other proofs of a certified
 * unit). The kiosk plays it once per step a sitting.
 */
export const LISTEN_FIRST_MEDIAN_MS = 1200;
const LISTEN_FIRST_SKILLS = new Set(['together', 'nearly', 'silver']);
export function wantsListenFirst(evidence, task, segment = null) {
  if (!task || !LISTEN_FIRST_SKILLS.has(task.skill) || (task.depth ?? 0) !== 0 || task.track === 'gold' || task.review) return false;
  if (segment?.certification?.[task.track === 'gold' ? 'gold' : 'silver']) return false;
  const joined = (Array.isArray(evidence) ? evidence : []).filter((item) => item?.task?.passageId === task.passageId
    && LISTEN_FIRST_SKILLS.has(item.task.skill) && (item.task.depth ?? 0) === 0);
  if (!joined.length) return true;
  const newest = joined.filter((item) => Number.isFinite(item.result?.diagnostics?.response_median_ms)).at(-1);
  return Boolean(newest) && newest.result.diagnostics.response_median_ms >= LISTEN_FIRST_MEDIAN_MS;
}

/**
 * `reviewedElsewhere`: reviews already played today in the learner's OTHER pieces (the cap is per household day across
 * pieces, Stage 5). The home desk counts them from every record; the kiosk gets the count with the coach state it loads.
 */
export function projectCoach({ plan, state, legacy = {}, dayKey, reviewedElsewhere = 0 }) {
  const current = stateFor(plan, state);
  const compatibleLegacy = !legacy.fingerprint?.contentSha256 || legacy.fingerprint.contentSha256 === plan.fingerprint ? legacy : {};
  const segments = plan.segments.map((segment) => segmentProjection(plan, current, compatibleLegacy, segment, dayKey));
  const due = segments.filter((segment) => segment.mastered && segment.masteredAt
    && (current.reviews[segment.id]?.dayKey ?? segment.masteredAt.slice(0, 10)) < dayKey)
    .sort((a, b) => (current.reviews[a.id]?.at ?? a.masteredAt).localeCompare(current.reviews[b.id]?.at ?? b.masteredAt));
  const reviewTask = due[0]?.demonstration;
  const setAsideToday = (id) => Boolean(dayKey) && current.setAside?.[id] === dayKey;
  // R3: a unit that has stepped back to the no-beat step twice today keeps struggling, certified or not.
  const regressedTwiceToday = (segment) => Boolean(dayKey) && current.regressions?.[segment.id]?.dayKey === dayKey && current.regressions[segment.id].count >= 2;
  const isJoin = (segment) => segment.kind === 'join';
  const passages = segments.filter((segment) => !isJoin(segment));
  const silverIds = new Set(passages.filter((segment) => segment.certification.silver).map((segment) => segment.id));
  // A join can be played once every passage under it has its first (Bronze) certificate.
  const eligible = (segment) => !isJoin(segment) || segment.memberPassages.every((id) => silverIds.has(id));
  const available = segments.filter((segment) => !segment.certification.silver && eligible(segment));
  // LAPS (2026-11-23 night): Bronze on every passage, then the Silver lap over the joins lowest level first
  // (A+B, C+D … then A–D … the whole piece last), then the Gold lap (passages, then the joins below the top),
  // then Diamond (Polish). Only the recommendation follows the laps: any unit can still be chosen and records.
  const level = new Map();
  for (const segment of segments) if (isJoin(segment)) level.set(segment.id, 1 + Math.max(0, ...segment.members.map((id) => level.get(id) ?? 0)));
  const joinLap = segments.filter(isJoin).sort((a, b) => level.get(a.id) - level.get(b.id) || a.inMeasure - b.inMeasure);
  const finalUnit = segments.find((segment) => segment.final) ?? (passages.length === 1 ? passages[0] : null);
  // THE GOLD LAP (2026-12-01, owner): one interleaved order for every piece. Each join comes straight after its
  // second half (A, B, A+B, C, D, C+D, then joins of joins), so a pair is stitched while both halves are fresh.
  // ops:docs/superpowers/specs/2026-12-01-learn-gold-lap-routing-and-badge-hold-design.md
  const byId = new Map(segments.map((segment) => [segment.id, segment]));
  const walk = (unit) => (!unit ? [] : isJoin(unit) ? [...unit.members.flatMap((id) => walk(byId.get(id))), unit] : [unit]);
  const walked = finalUnit && isJoin(finalUnit) ? walk(finalUnit) : [...passages];
  const strays = segments.filter((segment) => !walked.includes(segment)); // units outside the final join's tree
  const goldLap = [...walked, ...strays].filter((segment) => !segment.final && segment.skills.some((task) => task.track === 'gold'));
  const pieceSilver = Boolean(finalUnit?.certification.silver);
  // CONSOLIDATION (2026-12-01, owner), when the household turns it on (`certification.goldHoldOvernight`, default off since
  // 2026-12-01 evening): the Gold lap's GOLD steps are not recommended on the household day the piece got Silver. Timed play on notes learned that day loads two new demands at once; the next day the notes have settled.
  // Held means not RECOMMENDED: a child who picks a Gold step still plays it and it records. A held unit's clean check and a
  // join's Silver step are not Gold work and stay recommended. The day is the achievement's household day; an achievement
  // without one (legacy, or Silver carried from Gold) is not held: a UTC date could name the wrong household day.
  const pieceSilverDay = pieceSilver ? String(current.achievements[finalUnit.tasks.find((task) => task.assist === 'none')?.key]?.dayKey ?? '') : '';
  const goldHeld = Boolean(plan.certification?.goldHoldOvernight === true && dayKey && /^\d{4}-\d{2}-\d{2}$/.test(pieceSilverDay) && pieceSilverDay >= String(dayKey).slice(0, 10));
  const goldOpensOn = goldHeld ? new Date(Date.parse(`${pieceSilverDay}T00:00:00Z`) + 86400000).toISOString().slice(0, 10) : null;
  const lap =passages.some((segment) => !segment.certification.silver) ? 'bronze'
    : !pieceSilver && joinLap.length > 0 ? 'silver' : goldLap.some((segment) => !segment.certification.gold) ? 'gold' : 'diamond';
  const lapUnits = lap === 'bronze' ? passages : lap === 'silver' ? joinLap : lap === 'gold' ? goldLap : [];
  const lapProgress = lap === 'diamond' ? { done: 0, total: 1 }
    : { done: lapUnits.filter((segment) => (lap === 'gold' ? segment.certification.gold : segment.certification.silver)).length, total: lapUnits.length };
  const open = lap === 'bronze' || lap === 'silver' ? lapUnits.filter((segment) => !segment.certification.silver && eligible(segment)) : [];
  const resume = liveResume(plan, segments, current.resume);
  // A drill continues the take that was missed, on whatever unit the child chose.
  const drill = resume && resume.depth > 0 && !isGoldWork(resume)
    && (available.some((segment) => segment.id === resume.passageId) || reviewRoot(resume)) && !setAsideToday(resume.passageId) ? resume : null;
  // Test out first: a unit nobody has touched opens on its hints-off check; once a take, a count
  // or any ready step exists (or the check was missed), it walks the hands first.
  const touched = (segment) => segment.skills.some((task) => task.track === 'silver' && task.assist !== 'none' && task.ready)
    || current.evidence.some((item) => item.task?.passageId === segment.id && !isGoldWork(item.task));
  const nextStep = (segment) => {
    const pending = segment.skills.filter((task) => task.track === 'silver' && !task.ready);
    return (plan.certification.testOutFirst !== false && !touched(segment) && pending.find((task) => task.assist === 'none')) || pending[0];
  };
  // R5, THE HANDS WARM-UP (2026-12-02, owner): a passage coming back on a later day to its first both-hands step (`together`,
  // or a later both-hands step while `together` has no achievement) plays each hand once first, right then left, one free
  // take each, when both hands were learned on an EARLIER household day and neither hand was played on it today. Any judged
  // take clears that hand for the day (`state.handWarmups[unit] = { dayKey, parts }`); it proves nothing (its own key tag).
  // Not for a passage with Silver (R4 covers it), a join, or an authored ladder.
  // The rule reads the GENERATED ladder's hand steps by their skill names (`right`, `left`, `together`); an authored ladder
  // names its own steps, so it is left out rather than guessed at.
  const handNames = { right: 'rh', left: 'lh' };
  const handsWarmUp = (segment) => {
    if (!dayKey || isJoin(segment) || segment.authoredLadder || segment.certification.silver) return null;
    const step = nextStep(segment);
    if (!step || !(step.parts.includes('rh') && step.parts.includes('lh'))) return null;
    const together = segment.skills.find((task) => task.skill === 'together');
    if (together && current.achievements[together.key]) return null;
    const hands = segment.skills.filter((task) => handNames[task.skill]);
    if (!hands.length || !hands.every((task) => {
      const earned = current.achievements[task.key]?.dayKey;
      return /^\d{4}-\d{2}-\d{2}$/.test(String(earned ?? '')) && earned < String(dayKey).slice(0, 10);
    })) return null;
    // Any judged one-hand take on this passage today counts as the hands played (a hand step, a one-hand recovery drill, a
    // one-hand beat step): the warm-up is for hands not touched today, whatever the take was.
    const handPlayedToday = current.evidence.some((item) => item.dayKey === dayKey && item.task?.passageId === segment.id
      && item.task.parts?.length === 1 && (item.task.parts[0] === 'rh' || item.task.parts[0] === 'lh'));
    if (handPlayedToday) return null;
    const warmed = current.handWarmups?.[segment.id]?.dayKey === dayKey ? current.handWarmups[segment.id].parts ?? [] : [];
    const part = partsOf(hands.map((task) => handNames[task.skill])).find((hand) => !warmed.includes(hand));
    return part ? makeCoachTask(plan, { passageId: segment.id, skill: 'hands-warm-up', reason: 'hands-warm-up',
      label: part === 'rh' ? 'Warm up: right hand' : 'Warm up: left hand', parts: [part], mode: 'free', track: 'silver', depth: 0,
      range: { start: segment.inMeasure, end: segment.outMeasure }, criteria: { ...plan.criteria } }) : null;
  };
  const lapStep = (segment) => handsWarmUp(segment) ?? nextStep(segment);
  // A Silver recovery drill saved on an EARLIER household day (no take on its passage today) waits behind the hands
  // warm-up too: two missed both-hands takes leave a both-hands drill, and it would otherwise go straight back to both
  // hands. The drill itself is kept and resumes once both hands are warmed up. A drill started today is never preceded.
  const drillWarmUp = drill && !isGoldWork(drill) && !current.evidence.some((item) => item.dayKey === dayKey && item.task?.passageId === drill.passageId)
    ? ((segment) => (segment ? handsWarmUp(segment) : null))(segments.find((segment) => segment.id === drill.passageId)) : null;
  const inOrder = [...open.filter((segment) => !setAsideToday(segment.id)), ...open.filter((segment) => setAsideToday(segment.id))];
  const by = (value) => Object.fromEntries(segments.map((segment) => [segment.id, value(segment)]));
  const byPassage = (value) => Object.fromEntries(passages.map((segment) => [segment.id, value(segment)]));
  // R4, THE WARM-UP (2026-12-01, owner): the first Gold step of a household day on a certified unit is preceded by ONE free
  // play-through of the unit, unless the unit was already played today (a passing free take, a Gold take, or the
  // warm-up itself, `state.warmups[unit] = dayKey`). Any take clears it; it proves nothing (its own key tag).
  // Only a unit with its Silver (a passage's Bronze): one still being learned is played free on its own lap anyway.
  const playedToday = (segment) => !dayKey || !segment.certification.silver || current.warmups?.[segment.id] === dayKey
    || current.evidence.some((item) => item.dayKey === dayKey && item.task?.passageId === segment.id
      && (goldLineage(item.task) || (item.task.mode === 'free' && item.passedCredits.includes(item.task.key))));
  const warmUp = (segment) => makeCoachTask(plan, { passageId: segment.id, skill: 'warm-up', label: 'Warm up', parts: segment.playableParts,
    range: { start: segment.inMeasure, end: segment.outMeasure }, mode: 'free', criteria: { ...plan.criteria }, track: 'gold', reason: 'warm-up', depth: 0 });
  const goldStep = (segment, held = goldHeld) => {
    if (held || segment.certification.gold || segment.silverGated) return null;
    if (isJoin(segment)) {
      // Join Gold opens once the join is played through and both halves are Gold; it tests out at score tempo first.
      if (!segment.certification.silver || !segment.members.every((id) => segments.find((item) => item.id === id)?.certification.gold)) return null;
      const timedBefore = current.evidence.some((item) => item.task?.passageId === segment.id && isGoldWork(item.task));
      return (!timedBefore && segment.skills.find((task) => task.mastery && !task.ready)) || segment.skills.find((task) => task.track === 'gold' && !task.ready) || null;
    }
    return segment.skills.find((task) => task.track === 'gold' && !task.ready && !(task.rhythm && current.skippedRhythm?.[segment.id])) ?? null;
  };
  const goldMap = by((segment) => { const step = goldStep(segment); return step && !playedToday(segment) ? warmUp(segment) : step; });
  // The unit's Gold step with the consolidation hold set aside: what a child who CHOOSES Gold on the held day plays (the
  // kiosk's "Back to Gold", or the Gold lane after a check that opens Gold). Same warm-up and skipped-rhythm rules as
  // `gold`, and identical to it when nothing is held. The hold still governs what is RECOMMENDED.
  const goldOnChoice = goldHeld
    ? by((segment) => { const step = goldStep(segment, false); return step && !playedToday(segment) ? warmUp(segment) : step; })
    : goldMap;
  // The Gold lap in order, units set aside today last (like the Bronze and Silver laps), so a set-aside moves on.
  // Each stop: a held unit's clean check (Silver earned under an older bar, the new one not met), else its next Gold step.
  // A join waits for both halves' Gold; units set aside today go to the back. ONE target for the rail, the home strip and
  // the step after a celebration: `recommended` and `piece.nextPassageId`.
  const halvesGold = (segment) => !isJoin(segment) || segment.members.every((id) => byId.get(id)?.certification.gold);
  // A join with no Silver yet (the piece was played through first) is a stop on its next Silver step once its halves have Gold.
  const stopTask = (segment) => (segment.silverGated ? segment.skills.find((task) => task.assist === 'none') ?? null
    : isJoin(segment) && !segment.certification.silver ? nextStep(segment) ?? null : goldMap[segment.id]);
  const goldStops = pieceSilver ? goldLap.filter((segment) => !segment.certification.gold && halvesGold(segment) && stopTask(segment)) : [];
  const nextGold = [...goldStops.filter((segment) => !setAsideToday(segment.id)), ...goldStops.filter((segment) => setAsideToday(segment.id))][0] ?? null;
  // THE REVIEW QUEUE (Stage 4, owner 2026-12-01): certified units whose freshness is due, oldest due day first, each played as
  // its proof (a Gold unit at score tempo, else its hints-off check) flagged `review`. Not units held on their Silver bar (their
  // clean check is already the recommendation), skipped today (`reviewSkipped`) or set aside today. At most REVIEWS_PER_SITTING a
  // household day, counting the reviews already played (a refresh or a lapse writes `retention[unit].lastDay`). Recommended
  // ahead of new work and the Gold lap's stop; a live recovery drill still continues first. Reviews pay nothing.
  const freshness = by((segment) => unitFreshness(plan, current, segment, dayKey));
  const reviewOf = (segment) => {
    if (!segment.certification.gold) return segment.tasks.find((task) => task.assist === 'none') ?? segment.tasks.find((task) => task.completes) ?? null;
    const timed = segment.tasks.filter((task) => task.track === 'gold' && task.mode === 'cued' && !task.rhythm && sameParts(task.parts, segment.playableParts));
    return timed.find((task) => task.mastery) ?? [...timed].sort((a, b) => b.tempoPercent - a.tempoPercent)[0] ?? null;
  };
  const walkRank = (segment) => { const at = goldLap.indexOf(segment); return at >= 0 ? at : goldLap.length + segments.indexOf(segment); };
  const reviewedToday = reviewsPlayedOn(current, dayKey) + (Number.isInteger(reviewedElsewhere) && reviewedElsewhere > 0 ? reviewedElsewhere : 0);
  const dueReviews = !dayKey ? [] : segments
    .filter((segment) => freshness[segment.id]?.due && !segment.silverGated && current.reviewSkipped?.[segment.id] !== dayKey && !setAsideToday(segment.id))
    .map((segment) => ({ segment, task: reviewOf(segment) })).filter((item) => item.task)
    // Ties on the due day follow the Gold lap's walk (units off the walk last, in plan order), so the first review is the next Gold stop.
    .sort((a, b) => freshness[a.segment.id].dueDay.localeCompare(freshness[b.segment.id].dueDay) || walkRank(a.segment) - walkRank(b.segment))
    .slice(0, Math.max(0, REVIEWS_PER_SITTING - reviewedToday))
    .map(({ task }) => ({ ...task, review: true, reason: 'freshness' }));
  // The unit the lap walks to next, without the reviews (the home strip's next unit).
  const lapNext = drillWarmUp ?? drill ?? (lap === 'gold' ? (nextGold ? stopTask(nextGold) : null) : inOrder.map(lapStep).find(Boolean) ?? null);
  const chosenNext = drillWarmUp ?? drill ?? dueReviews[0] ?? lapNext;
  // LISTEN FIRST: the kiosk plays the bars before the child plays them (`wantsListenFirst`).
  const recommended = chosenNext
    ? { ...chosenNext, listenFirst: wantsListenFirst(current.evidence, chosenNext, segments.find((segment) => segment.id === chosenNext.passageId)) }
    : chosenNext;
  // The board's Review button: the first queued review, else a mastery review of a Gold unit (offered, never recommended).
  const review = dueReviews[0] ?? (reviewTask ? { ...reviewTask, review: true } : null);
  const baseBpm = Number.isFinite(plan.tempoMap?.[0]?.bpm) && plan.tempoMap[0].bpm > 0 ? plan.tempoMap[0].bpm : null;
  return { segments, recommended, review, state: current, lap, lapProgress, baseBpm,
    goldResume: ((task) => ((current.ladder ?? 1) < LADDER_REVISION && bypassesUntriedGoldStep(segments, current, task) ? null : task))(liveResume(plan, segments, current.goldResume)),
    gold: goldMap,
    // R5: each unit's hands warm-up when one is due now (the right hand, then the left), else null.
    handsWarmUp: by(handsWarmUp),
    // The unit's Gold step when the child chooses Gold, the consolidation hold set aside (equal to `gold` when nothing is held).
    goldOnChoice,
    // FROM MEMORY (Stage 6): a Gold unit's optional memory step, else null. Offered by the kiosk, never recommended.
    memory: by((segment) => (segment.certification.gold && segment.memory ? segment.memory : null)),
    // FRESHNESS: per certified unit `{ level, lapses, dueDay, due }`, else null. A due unit's coin is drawn dull.
    freshness,
    // The review queue (Stage 4): at most REVIEWS_PER_SITTING review tasks for today, the first one recommended.
    dueReviews,
    // The day the Gold lap's Gold steps are recommended again, when the piece got Silver today (else null).
    goldOpensOn: lap === 'gold' ? goldOpensOn : null,
    // The Gold lap's units in walk order (the final join and units without Gold excluded).
    goldLapOrder: goldLap.map((segment) => segment.id),
    certifications: by((segment) => segment.certification),
    afterSetAside: by((segment) => open.find((other) => other.id !== segment.id && !setAsideToday(other.id))?.id
      ?? (lap === 'gold' ? goldStops.find((other) => other.id !== segment.id && !setAsideToday(other.id))?.id : null) ?? null),
    rhythmSkipped: by((segment) => Boolean(current.skippedRhythm?.[segment.id])),
    canSetAside: by((segment) => !setAsideToday(segment.id) && ((!segment.certification.silver && missedTwice(current, segment)) || regressedTwiceToday(segment)
      || (segment.silverGated && checksMissedTwiceToday(current, segment, dayKey)))),
    piece: { total: passages.length,
      silver: passages.filter((segment) => segment.certification.silver).length,
      gold: passages.filter((segment) => segment.certification.gold).length,
      // Piece Silver is the whole piece played: the final join, or the one passage of a one-passage piece.
      joins: { total: segments.length - passages.length, silver: segments.filter((segment) => isJoin(segment) && segment.certification.silver).length,
        gold: segments.filter((segment) => isJoin(segment) && segment.certification.gold).length },
      // Polish (the final join played in time) opens when every passage and every join below the top is Gold.
      polishReady: passages.length > 0 && segments.filter((segment) => !segment.final).every((segment) => Boolean(segment.certification.gold)),
      pieceSilver,
      // In the Gold lap this is the walk's target (the unit `recommended` names when no review is due); before it, the next passage to Bronze.
      nextPassageId: lap === 'gold' ? lapNext?.passageId ?? null : open.find((segment) => !isJoin(segment))?.id ?? null },
    retainedLegacy: { passages: legacy.learn?.passages ?? {}, compatible: compatibleLegacy === legacy } };
}

const certificateStamp = (value) => (value ? value.at ?? 'legacy' : null);
function freshSummary(freshness = {}) {
  const units = Object.entries(freshness ?? {}).filter(([, value]) => value)
    .map(([id, value]) => ({ id, dueDay: value.dueDay, level: value.level, due: Boolean(value.due) }))
    .sort((a, b) => a.dueDay.localeCompare(b.dueDay) || a.id.localeCompare(b.id));
  const ahead = units.filter((unit) => !unit.due).map((unit) => unit.dueDay);
  return { due: units.filter((unit) => unit.due).length, nextDueDay: ahead[0] ?? null, units };
}

/** The per-passage mastery other surfaces read, stored with each saved coaching event. */
export function coachSummary(projection, { now, state = projection.state }) {
  return { total: projection.piece.total, silver: projection.piece.silver, gold: projection.piece.gold,
    nextPassageId: projection.piece.nextPassageId, setAside: { ...(state?.setAside ?? {}) },
    // The score's opening tempo, so a reader without the score (the home desk) can apply the Gold ladder's bpm floor.
    baseBpm: projection.baseBpm ?? null,
    joins: projection.piece.joins, pieceSilver: projection.piece.pieceSilver,
    passages: projection.segments.filter((segment) => segment.kind !== 'join').map((segment) => ({ id: segment.id, start: segment.inMeasure, end: segment.outMeasure, parts: segment.playableParts,
      silver: certificateStamp(segment.certification.silver), gold: certificateStamp(segment.certification.gold) })),
    // FRESHNESS (Stage 5): every certified unit's schedule, how many are due, and the next day one falls due.
    fresh: freshSummary(projection.freshness),
    updatedAt: now };
}

/**
 * A whole-beat shifted entry the run tested for on a failed cued take
 * (`result.entryShift`, browser performance/entryShift.js): +k beats late, −k
 * early, 0 when tested and none was named, null when the take was not tested.
 */
export function entryShiftBeats(result) {
  if (!result?.entryShift) return null;
  const beats = result.entryShift.beats;
  return Number.isInteger(beats) && Math.abs(beats) <= 2 ? beats : 0;
}
const SHIFT_WORDS = Object.freeze({ 1: 'one beat', 2: 'two beats' });

const burdenOf = (diagnostics = {}) => ((diagnostics.missed_notes ?? 0) + (diagnostics.wrong_notes ?? 0)) / (diagnostics.expected_notes || 1);
const HAND_GAP = 0.25;
/** The share of a join's missed and wrong notes one half must carry for the coach to step down to it. */
const HALF_SHARE = 0.75;
/**
 * The smaller step after two misses on a whole join: the hand that broke across
 * the join when one hand is clearly worse than the other; otherwise the seam (the
 * last bar of the first unit and the first bar of the next) when the worst bar sits
 * on it; otherwise, when the misses sit inside one half, that half (a step down to the smaller
 * join or the passage). Null leaves the generic bar-then-hand ladder to run.
 */
function joinRecovery(plan, join, task, result) {
  if (task.parts.length > 1) {
    const burdens = task.parts.map((part) => ({ part, burden: burdenOf(result.parts?.[part]?.diagnostics) })).sort((a, b) => b.burden - a.burden);
    if (burdens[0].burden - burdens[1].burden >= HAND_GAP) return { range: { ...task.range }, parts: [burdens[0].part], reason: 'one-hand' };
  }
  const ranked = Object.entries(result.spans ?? {}).map(([id, span]) => ({ measure: Number(id.replace(/^measure:/, '')), burden: burdenOf(span.diagnostics), count: span.diagnostics?.expected_notes }))
    .filter((span) => Number.isInteger(span.measure) && span.count > 0 && span.burden > 0).sort((a, b) => b.burden - a.burden || a.measure - b.measure);
  const onSeam = (span) => span.measure === join.seam.left || span.measure === join.seam.right;
  const worst = ranked[0];
  // The seam is the trouble only when its bars are worse than every bar away from it: misses spread evenly
  // through a half that happens to start at the seam sit in that half, not on the seam.
  if (worst && onSeam(worst) && !ranked.some((span) => !onSeam(span) && span.burden >= worst.burden)) {
    return { range: { start: join.seam.left, end: join.seam.right }, parts: [...task.parts], reason: 'seam' };
  }
  // STEP DOWN (2026-11-23 late): the misses sit inside one half (every missed or wrong note there, or at least
  // HALF_SHARE of them): practise that half, the smaller join or the passage, then step back up.
  const halves = join.members.map((id) => plan.segments.find((segment) => segment.id === id)).filter(Boolean);
  const errors = (half) => Object.entries(result.spans ?? {}).reduce((sum, [id, span]) => {
    const measure = Number(id.replace(/^measure:/, ''));
    return Number.isInteger(measure) && measure >= half.inMeasure && measure <= half.outMeasure
      ? sum + (span.diagnostics?.missed_notes ?? 0) + (span.diagnostics?.wrong_notes ?? 0) : sum;
  }, 0);
  const load = halves.map((half) => ({ half, errors: errors(half) }));
  const total = load.reduce((sum, item) => sum + item.errors, 0);
  const heavy = total > 0 ? load.find((item) => item.errors / total >= HALF_SHARE) : null;
  const heavyParts = heavy ? task.parts.filter((part) => partsOf(heavy.half.playableParts).includes(part)) : [];
  if (heavy && heavyParts.length) return { range: { start: heavy.half.inMeasure, end: heavy.half.outMeasure }, parts: heavyParts,
    reason: 'smaller-join', stepDown: heavy.half.id };
  return null;
}

/**
 * The smaller step after two misses. A join's step down to its heavy half comes first, then the no-beat step (R1,
 * `noBeat`) for a cued take that misses on notes, then the smaller step below. Timing-only misses slow down. Otherwise the
 * hardest bar (for an unfinished take, the first bar it did not reach) is
 * practised with the bar before it, so the drill includes the way into it; when
 * that is already the task, the bar alone; a one-bar task drops to its harder hand.
 */
function recovery(plan, task, result, { evidence = [], dayKey = null } = {}) {
  const smaller = smallerStep(plan, task, result);
  // A join whose misses sit in one half keeps its step down to that half; R1 then applies to the half's own take.
  if (smaller?.reason === 'smaller-join') return smaller;
  return noBeat(plan, task, result, { evidence, dayKey }) ?? smaller ?? findTheNotes(plan, task, result);
}

/**
 * R1 (2026-12-01): a cued take that misses on NOTES (completeness under NO_BEAT_COMPLETENESS) is not helped by more
 * timed takes or a smaller timed drill. The same bars and hands, free, no beat, judged on the notes alone; two passes
 * return to the timed step (the existing parent return). Timing-only misses keep the slower-beat path.
 * See ops:docs/superpowers/plans/2026-12-01-learn-coach-regression-reinforcement.md.
 */
function noBeat(plan, task, result, { evidence = [], dayKey = null } = {}) {
  // Passed free play of these bars today and back at the timed step still missing: the beat is the problem now, so
  // escalate to the smaller step instead of looping.
  if (evidence.some((item) => item.dayKey === dayKey && item.task?.reason === 'no-beat' && item.task.parent?.key === task.key
    && item.passedCredits.includes(item.task.key))) return null;
  if (task.mode !== 'cued' || task.rhythm || task.reason === 'no-beat' || (task.depth ?? 0) >= MAX_DRILL_DEPTH) return null;
  if (!((result.criteria?.completeness ?? 1) < NO_BEAT_COMPLETENESS)) return null;
  return makeCoachTask(plan, { ...task, ...unbarred(plan, task), skill: 'no-beat', mode: 'free', tempoPercent: null, stepTempoPercent: null,
    criteria: { completeness: task.criteria.completeness, cleanliness: task.criteria.cleanliness },
    required: null, assist: null, stallSeconds: null, legacyRequired: null, stepDown: null, mastery: false, completes: false,
    label: 'Without the beat', parent: task, depth: (task.depth ?? 0) + 1, reason: 'no-beat' });
}

/**
 * THE FLOOR: no smaller step is left (the deepest drill, or one bar in one hand) and the misses are notes, not
 * timing. The same bars and hands with the click still running and the notes judged without the clock
 * (`metronome`), so a child who cannot yet find the notes at the beat finds them first; two passes return to
 * the timed drill it came from. Was: the coach handed back the same drill, and a child missed it 19 times in a
 * row at the slowest speed, every miss a missing note (2026-11-24, Santa Claus bars 1-5 at 30%).
 */
function findTheNotes(plan, task, result) {
  if (task.mode !== 'cued' || task.rhythm || task.reason === 'find-notes') return null;
  const notesMissing = (result.criteria?.completeness ?? 0) < task.criteria.completeness
    || (result.criteria?.cleanliness ?? 0) < task.criteria.cleanliness;
  if (!notesMissing) return null;
  return makeCoachTask(plan, { ...task, mode: 'metronome', criteria: { completeness: task.criteria.completeness, cleanliness: task.criteria.cleanliness },
    required: null, assist: null, stallSeconds: null, legacyRequired: null, stepDown: null,
    label: 'Find the notes', parent: task, depth: Math.min(MAX_DRILL_DEPTH, (task.depth ?? 0) + 1), reason: 'find-notes', mastery: false, completes: false });
}

/**
 * A drill is practice of the notes, never the unit's Silver bar: it takes the note steps' criteria and sheds the check's unit kind.
 * A drill of "Almost on your own" (`nearly`, 95%) takes the note steps' criteria too: 95% on a bar or two rebuilds the wall the
 * step is there to lower. The step itself still asks 95% when the drill hands back to it. Drills keep `skill`, so deeper ones too.
 */
const unbarred = (plan, task) => (task.unitKind || task.allowance || task.skill === 'nearly' ? { criteria: { ...plan.criteria }, unitKind: undefined, allowance: undefined } : {});

function smallerStep(plan, task, result) {
  if ((task.depth ?? 0) >= MAX_DRILL_DEPTH) return null;
  let range = { ...task.range };
  let parts = [...task.parts];
  let tempoPercent = task.tempoPercent;
  const timingOnly = task.mode === 'cued' && result.criteria?.completeness >= task.criteria.completeness
    && result.criteria?.cleanliness >= task.criteria.cleanliness;
  // The join being played whole: the task's own unit, or the half a step down is practising (it can step down again).
  const join = plan.segments.find((segment) => segment.id === (task.stepDown ?? task.passageId) && segment.kind === 'join');
  const joinDrill = join && !timingOnly && ((task.depth ?? 0) === 0 || task.stepDown) && sameRange(range, { start: join.inMeasure, end: join.outMeasure })
    ? joinRecovery(plan, join, task, result) : null;
  // RHYTHM RECOVERY: timing is what keeps failing and there is no slower step left (or the child has already
  // been slowed to it). Take the pitch away: any key, a percussive sound, just WHEN. Never inside itself.
  // The slower speeds are the plan's own rungs (so a configured ladder is honoured), lowest first.
  const slower = plan.goldTempos?.length ? plan.goldTempos : goldTemposFor(null, plan.tempoMap);
  // A missed rhythm take slows down first, over the SAME bars and hands, whatever it missed: with no pitch asked
  // every miss is a rhythm miss, and a pass at the slower speed clears the rhythm step itself (`canProve`). Was:
  // a tap gone missing shrank it to one bar at score tempo, three levels down with nowhere left to go, and a
  // child sat 40 takes there (2026-11-24). Only at the slowest speed does it shrink to bars.
  // Each slower speed REPLACES the one before under the same parent (85, then 70, then 50, all one level below the
  // step), so a pass returns straight to the step it cleared, never up to a drill already failed, and the drill
  // depth is left for the bars at the slowest speed.
  if (task.rhythm && tempoPercent > slower[0]) {
    const down = slower.filter((value) => value < tempoPercent).at(-1) ?? slower[0];
    const sideways = task.reason === 'slower-beat' && task.parent && sameRange(task.range, task.parent.range) && sameParts(task.parts, task.parent.parts);
    const parent = sideways ? task.parent : task;
    return makeCoachTask(plan, { ...task, tempoPercent: down, stepTempoPercent: null, required: null, assist: null, stallSeconds: null, legacyRequired: null, stepDown: null,
      label: 'Try a little slower', parent, depth: (parent.depth ?? 0) + 1, reason: 'slower-beat', mastery: false, completes: false });
  }
  if (timingOnly && !task.rhythm && tempoPercent <= slower[0] && !joinDrill) {
    return makeCoachTask(plan, { ...task, rhythm: true, required: null, assist: null, stallSeconds: null, legacyRequired: null,
      label: 'Tap the rhythm', parent: task, depth: (task.depth ?? 0) + 1, reason: 'rhythm', stepDown: null, mastery: false, completes: false });
  }
  if (joinDrill) {
    range = joinDrill.range; parts = joinDrill.parts;
  } else if (timingOnly && tempoPercent > slower[0]) {
    tempoPercent = slower.filter((value) => value < tempoPercent).at(-1) ?? slower[0];
  } else if (range.end > range.start) {
    // An unfinished take has every unreached bar fully missed, so the place it stopped is the first gap.
    const unfinished = task.mode === 'free' && (result.criteria?.completeness ?? 1) < 1;
    const spans = Object.entries(result.spans ?? {}).map(([id, span]) => ({
      measure: Number(id.replace(/^measure:/, '')), count: span.diagnostics?.expected_notes, missed: span.diagnostics?.missed_notes ?? 0, wrong: span.diagnostics?.wrong_notes ?? 0,
      burden: ((span.diagnostics?.missed_notes ?? 0) + (span.diagnostics?.wrong_notes ?? 0)) / (span.diagnostics?.expected_notes || 1),
    })).filter((span) => Number.isInteger(span.measure) && span.measure >= range.start && span.measure <= range.end && span.count > 0)
      .filter((span) => !unfinished || span.missed > 0)
      // The bar with the most missed + wrong notes is the one worth drilling; a short chord bar with a high share is not.
      // Ties fall to the higher burden, then the lower bar.
      .sort((a, b) => (unfinished ? 0 : (b.missed + b.wrong) - (a.missed + a.wrong) || b.burden - a.burden) || a.measure - b.measure);
    if (spans.length) {
      const hard = spans[0].measure;
      const linked = { start: Math.max(range.start, hard - 1), end: hard };
      range = sameRange(linked, range) ? { start: hard, end: hard } : linked;
    } else range = { start: range.start, end: range.start + Math.max(1, Math.ceil((range.end - range.start + 1) / 2)) - 1 };
  } else if (parts.length > 1) {
    parts.sort((a, b) => {
      const burden = (part) => {
        const d = result.parts?.[part]?.diagnostics ?? {};
        return ((d.missed_notes ?? 0) + (d.wrong_notes ?? 0)) / (d.expected_notes || 1);
      };
      return burden(b) - burden(a) || (a === 'rh' ? -1 : b === 'rh' ? 1 : a.localeCompare(b));
    });
    parts = parts.slice(0, 1);
  } else return null;
  if (joinDrill?.stepDown) {
    const half = plan.segments.find((segment) => segment.id === joinDrill.stepDown);
    return makeCoachTask(plan, { ...task, ...unbarred(plan, task), range, parts, required: null, assist: null, stallSeconds: null, legacyRequired: null,
      label: `Play bars ${half.inMeasure + 1}–${half.outMeasure + 1}`, parent: task, depth: (task.depth ?? 0) + 1,
      reason: 'smaller-join', stepDown: half.id, mastery: false, completes: false });
  }
  const reason = joinDrill ? joinDrill.reason : timingOnly && tempoPercent !== task.tempoPercent ? 'slower-beat' : sameRange(range, task.range) ? 'one-hand' : 'focus-bars';
  return makeCoachTask(plan, { ...task, ...unbarred(plan, task), range, parts, tempoPercent, required: null, assist: null, stallSeconds: null, legacyRequired: null, stepDown: null,
    label: reason === 'slower-beat' ? 'Try a little slower' : reason === 'one-hand' ? 'Practice one hand' : reason === 'seam' ? 'Practice the join' : 'Practice these bars',
    parent: task, depth: (task.depth ?? 0) + 1, reason, mastery: false, completes: false });
}

/**
 * Back-chaining: a passed drill on the closing bars of the step it came from
 * grows by one bar toward that step's start, so every take still ends on the
 * bars already learned. Null when the next bar back is the parent step itself,
 * or when the drill is not the parent's tail at the parent's hands and pace:
 * the drill then returns to its parent as before.
 */
function backChain(plan, task) {
  const parent = task.parent;
  if (!parent || task.stepDown || task.mode !== parent.mode || task.tempoPercent !== parent.tempoPercent || !sameParts(task.parts, parent.parts)) return null;
  if (task.range.end !== parent.range.end || task.range.start <= parent.range.start) return null;
  const range = { start: task.range.start - 1, end: task.range.end };
  if (sameRange(range, parent.range)) return null;
  return makeCoachTask(plan, { ...task, range, reason: 'back-chain', label: 'Practice these bars', stepDown: null });
}

/**
 * A take played at a tempo the child CHOSE above its step's own (the drill header's tempo track).
 * A pass is a test-out of the unit's Gold lap up to that tempo: every Gold step of the same bars whose
 * hands the take covered and whose tempo is at or below the played one is earned at once (a beat step
 * by any covered tempo; a pitch-free rhythm take tests out only rhythm steps). Steps above stay as they
 * were. A miss changes nothing: no step is charged with it, no smaller step is offered, and the child
 * goes back to the step's own tempo. The rhythm step alone may also be taken DOWN; a pass at any tempo
 * clears it (never a note step). The tempos come from the plan, never from a list here.
 * ops:docs/superpowers/specs/2026-11-23-piano-drill-header-tempo-volume-design.md
 */
const chosenTempo = (task) => task.mode !== 'free' && !task.stepDown && Number.isFinite(task.stepTempoPercent) && task.tempoPercent !== task.stepTempoPercent;
function testedOutBy(task, candidate) {
  if (candidate.track !== 'gold' || candidate.passageId !== task.passageId || candidate.assist === 'none') return false;
  if (!sameRange(candidate.range, task.range) || !candidate.parts.every((part) => task.parts.includes(part))) return false;
  if (task.rhythm && !candidate.rhythm) return false;
  // The rhythm step is a warm-up, not a speed rung: any passing take that covers its bars and hands clears it.
  if (candidate.rhythm) return true;
  // A beat take (notes found with the click, timing not judged) tests out only beat steps.
  if (task.mode === 'metronome' && candidate.mode !== 'metronome') return false;
  if (candidate.mode === 'metronome') return true;
  return candidate.mode === 'cued' && Number.isFinite(candidate.tempoPercent) && candidate.tempoPercent <= task.tempoPercent;
}
function applyChosenTempo(current, task, result, { plan, now, dayKey, id, slot }) {
  const step = plan.tasks.find((item) => item.key === coachTaskKey({ ...task, tempoPercent: task.stepTempoPercent }))
    ?? makeCoachTask(plan, { ...task, tempoPercent: task.stepTempoPercent, stepTempoPercent: null });
  const passed = passedFor(result, task);
  // A slower rhythm take (the warm-up taken down) clears that rhythm step and nothing else.
  const covered = !passed ? [] : task.tempoPercent < task.stepTempoPercent ? plan.tasks.filter((candidate) => candidate.key === step.key)
    : plan.tasks.filter((candidate) => testedOutBy(task, candidate));
  const keys = [...new Set([...covered.map((candidate) => candidate.key), ...(passed ? [task.key] : [])])];
  const entry = { id, task, at: now, dayKey, eligible: keys, passedCredits: keys, chosen: true,
    result: { criteria: result.criteria, diagnostics: result.diagnostics, spans: result.spans, parts: result.parts } };
  const next = { ...current, revision: current.revision + 1, evidence: [...current.evidence, entry].slice(-128),
    achievements: { ...current.achievements }, counts: { ...current.counts } };
  for (const candidate of covered) {
    const count = current.counts[candidate.key] ?? { attempts: 0, passes: 0, streak: 0 };
    next.counts[candidate.key] = { attempts: count.attempts + 1, passes: count.passes + 1, streak: count.streak + 1 };
    if (!next.achievements[candidate.key]) next.achievements[candidate.key] = { at: now, dayKey, provenance: 'tested-out', evidenceIds: [id] };
  }
  if (covered.some((candidate) => candidate.mastery)) next.reviews = { ...current.reviews, [task.passageId]: { at: now, dayKey } };
  next[slot] = passed && (next.achievements[step.key] || ready(next, step)) ? null : step;
  return next;
}

export function applyCoachEvent(state, event, options) {
  const before = stateFor(options.plan, state);
  const next = applyCoachEventToState(state, event, options);
  return next === before || next === state ? next : { ...next, ladder: LADDER_REVISION };
}

function applyCoachEventToState(state, event, { plan, now, dayKey, legacy = {} }) {
  const current = stateFor(plan, state);
  if (!event?.id || current.evidence.some((prior) => prior.id === event.id)) return current;
  if (!validTask(plan, event.task)) throw new Error('Invalid coaching task identity');
  const task = makeCoachTask(plan, event.task);
  const slot = isGoldWork(task) || goldLineage(task) ? 'goldResume' : 'resume';
  // Starting a take on a passage set aside today brings it back: the learner chose
  // it, so it is coached again (smaller steps, and "come back later" once more).
  // Choosing the R4 warm-up writes nothing: it is no step to resume, and it must not overwrite the saved one.
  if (event.type === 'selection' && (task.reason === 'warm-up' || task.reason === 'hands-warm-up' || isMemoryTask(task))) return current;
  if (event.type === 'selection') {
    const { [task.passageId]: _returned, ...setAside } = current.setAside ?? {};
    return { ...current, revision: current.revision + 1, [slot]: task,
      ...(current.setAside?.[task.passageId] ? { setAside } : {}) };
  }
  // The rhythm step passed over for this unit (it must never wall a child): nothing is earned, and the
  // Gold lap moves on to its next step here and never recommends the rhythm step for this unit again.
  if (event.type === 'skip-rhythm') return { ...current, revision: current.revision + 1,
    skippedRhythm: { ...current.skippedRhythm, [task.passageId]: dayKey },
    goldResume: current.goldResume?.passageId === task.passageId && current.goldResume?.rhythm ? null : current.goldResume ?? null };
  // A due review skipped for today (Stage 4): it leaves the review queue until tomorrow, and the review (or a recovery drill
  // under it) on this unit is no longer resumed. Nothing is earned, lapsed or refreshed.
  if (event.type === 'review-skip') {
    const leaves = (saved) => Boolean(saved && saved.passageId === task.passageId && reviewRoot(saved));
    return { ...current, revision: current.revision + 1, reviewSkipped: { ...current.reviewSkipped, [task.passageId]: dayKey ?? null },
      resume: leaves(current.resume) ? null : current.resume ?? null, goldResume: leaves(current.goldResume) ? null : current.goldResume ?? null };
  }
  if (event.type === 'set-aside') {
    const { [task.passageId]: _cleared, ...regressions } = current.regressions ?? {};
    return { ...current, revision: current.revision + 1,
      setAside: { ...current.setAside, [task.passageId]: dayKey },
      resume: current.resume?.passageId === task.passageId ? null : current.resume ?? null,
      goldResume: current.goldResume?.passageId === task.passageId ? null : current.goldResume ?? null,
      regressions };
  }
  if (event.type !== 'outcome' || !assessable(event.result, task)) return current;
  // R4: a warm-up take, passed or missed, clears the unit's warm-up for the day and proves nothing (no evidence, no counts).
  if (task.reason === 'warm-up') return { ...current, revision: current.revision + 1, warmups: { ...current.warmups, [task.passageId]: dayKey ?? null },
    resume: current.resume?.key === task.key ? null : current.resume ?? null };
  // R5: a hands warm-up take, passed or missed, clears that hand for the day and proves nothing (no evidence, no counts, no
  // step-back, no set-aside, no R3 regression).
  if (task.reason === 'hands-warm-up') {
    const prior = current.handWarmups?.[task.passageId];
    const parts = partsOf([...(prior?.dayKey === (dayKey ?? null) ? prior.parts ?? [] : []), ...task.parts]);
    return { ...current, revision: current.revision + 1, handWarmups: { ...current.handWarmups, [task.passageId]: { dayKey: dayKey ?? null, parts } } };
  }
  const result = event.result;
  if (isMemoryTask(task)) return applyMemory(plan, current, task, result, { now, dayKey, legacy });
  if (chosenTempo(task)) return applyChosenTempo(current, task, result, { plan, now, dayKey, id: event.id, slot });
  // A step down to a join's half, or the no-beat step, is practice: it proves none of the steps it resembles (no credit, no counts).
  const candidates = task.stepDown || noBeatLineage(task) ? [] : plan.tasks.filter((candidate) => {
    if (!canProve(task, candidate)) return false;
    const segment = plan.segments.find((item) => item.id === candidate.passageId);
    if (!segment.authoredLadder || candidate.source === 'demonstration') return true;
    const currentTask = segment.tasks.find((item) => !ready(current, item) && !legacyReady(legacy, segment, item));
    return currentTask?.key === candidate.key;
  });
  const eligible = [...new Set([...candidates.map((candidate) => candidate.key), task.key])];
  const passedCredits = [...new Set([...candidates.filter((candidate) => passedFor(result, candidate)).map((candidate) => candidate.key),
    ...(passedFor(result, task) ? [task.key] : [])])];
  const entry = { id: event.id, task, at: now, dayKey, eligible, passedCredits,
    result: { criteria: result.criteria, diagnostics: result.diagnostics, spans: result.spans, parts: result.parts } };
  let checkCounted = false;
  const next = { ...current, revision: current.revision + 1, evidence: [...current.evidence, entry].slice(-128),
    achievements: { ...current.achievements }, counts: { ...current.counts }, reviews: { ...current.reviews }, [slot]: task };
  // A judged Silver check moves its unit's bar (before the achievements below read it).
  const checkTask = task.assist === 'none' && !task.review ? plan.tasks.find((item) => item.key === task.key && item.unitKind) : null;
  if (checkTask) {
    const taken = silverBarTake(silverBarProgress(checkTask, current, dayKey), result);
    checkCounted = Boolean(taken.counted);
    if (taken.counted) next.silverBar = { ...current.silverBar, [checkTask.passageId]: { clean: taken.clean, allowed: taken.allowed, lastDay: dayKey ?? null } };
    else if (dayKey && !taken.close) {
      const prior = current.silverFails?.[checkTask.passageId];
      next.silverFails = { ...current.silverFails, [checkTask.passageId]: { dayKey, count: (prior?.dayKey === dayKey ? prior.count : 0) + 1 } };
    }
  }
  for (const candidate of candidates) {
    const count = current.counts[candidate.key] ?? { attempts: 0, passes: 0, streak: 0 };
    const pass = passedCredits.includes(candidate.key);
    next.counts[candidate.key] = { attempts: count.attempts + 1, passes: count.passes + Number(pass), streak: pass ? count.streak + 1 : 0 };
    // A review is played for freshness and pays nothing: it never writes an achievement, even on a unit certified only by
    // legacy progress, whose steps are not ready in the coach state (M4, Stage 4 review).
    if (!task.review && ready(next, candidate) && !next.achievements[candidate.key]) {
      next.achievements[candidate.key] = { at: now, dayKey, provenance: 'demonstrated', evidenceIds: next.evidence.filter((item) => item.passedCredits.includes(candidate.key)).slice(-3).map((item) => item.id) };
    }
  }
  if ((task.mastery || (task.review && task.assist === 'none')) && passedCredits.includes(task.key)) next.reviews[task.passageId] = { at: now, dayKey };
  const retention = freshnessUpdate(plan, current, task, result, { dayKey, legacy, passed: passedCredits.includes(task.key), checkCounted });
  if (retention) next.retention = { ...current.retention, [task.passageId]: retention };
  const equivalent = next.evidence.filter((item) => item.task.key === task.key);
  const successful = equivalent.slice(-3).filter((item) => item.passedCredits.includes(task.key)).length >= 2;
  if (task.parent && successful) next[slot] = backChain(plan, task) ?? task.parent;
  // A named shifted entry is a start that missed the count, not a passage too
  // hard to play: the same task again, never the smaller-task recovery.
  else if (equivalent.slice(-2).length === 2 && equivalent.slice(-2).every((item) => !item.passedCredits.includes(task.key))) {
    next[slot] = task.mode === 'cued' && entryShiftBeats(result) ? task : recovery(plan, task, result, { evidence: next.evidence, dayKey }) ?? task;
    // R3: each step-back to the no-beat step is counted per unit per day, in saved state (a reload must not reset it).
    // A recovery that only re-hands the no-beat step already offered (the same key) is not a new step-back.
    if (dayKey && next[slot]?.reason === 'no-beat' && next[slot].key !== current[slot]?.key) {
      const prior = current.regressions?.[task.passageId];
      next.regressions = { ...current.regressions, [task.passageId]: { dayKey, count: prior?.dayKey === dayKey ? prior.count + 1 : 1 } };
    }
  }
  else if (ready(next, task)) next[slot] = null;
  return next;
}

/**
 * A From memory take (Stage 6). A pass writes `state.memory[unit] = { at, dayKey }` and, when the unit is due, counts as its
 * freshness proof (once per household day, `retention[unit].lastDay`, and only while the day's reviews in this piece are under
 * REVIEWS_PER_SITTING). A miss writes nothing: no evidence, no count, no regression or step-back, no lapse. Neither ever
 * writes an achievement, a count, evidence or a resume slot.
 */
function applyMemory(plan, current, task, result, { now, dayKey, legacy }) {
  if (!passedFor(result, task)) return current;
  const next = { ...current, revision: current.revision + 1, memory: { ...current.memory, [task.passageId]: { at: now, dayKey: dayKey ?? null } } };
  const segment = plan.segments.find((item) => item.id === task.passageId);
  const entry = current.retention?.[task.passageId] ?? null;
  if (!dayKey || !segment || entry?.lastDay === dayKey || reviewsPlayedOn(current, dayKey) >= REVIEWS_PER_SITTING) return next;
  const compatibleLegacy = !legacy?.fingerprint?.contentSha256 || legacy.fingerprint.contentSha256 === plan.fingerprint ? legacy : {};
  const fresh = unitFreshness(plan, current, segmentProjection(plan, current, compatibleLegacy, segment, dayKey), dayKey);
  if (fresh?.due) next.retention = { ...current.retention, [task.passageId]: refreshed(entry ?? fresh, dayKey) };
  return next;
}

/**
 * FRESHNESS (Stage 3): the unit's new `state.retention` entry after this take, or null for no change. A proof take refreshes a
 * unit that was certified before it and is due: a hints-off check that counted under the current Silver bar (a 'close' take
 * does not), or a passing mastery (score-tempo Gold) take. Note steps, drills, step-downs, the no-beat step and chosen tempos
 * below mastery never do (the warm-up and chosen tempos return before this). A failed review take on a due unit lapses it. At most one
 * write per unit per household day (`lastDay`). Reviews pay nothing: no achievement or count is touched here.
 */
function freshnessUpdate(plan, current, task, result, { dayKey, legacy, passed, checkCounted }) {
  if (!dayKey || task.parent || (task.depth ?? 0) > 0 || task.stepDown || noBeatLineage(task)) return null;
  const segment = plan.segments.find((item) => item.id === task.passageId);
  if (!segment) return null;
  const entry = current.retention?.[segment.id] ?? null;
  if (entry?.lastDay === dayKey) return null;
  // The legacy record counts only for this content, exactly as projectCoach reads it.
  const compatibleLegacy = !legacy?.fingerprint?.contentSha256 || legacy.fingerprint.contentSha256 === plan.fingerprint ? legacy : {};
  const fresh = unitFreshness(plan, current, segmentProjection(plan, current, compatibleLegacy, segment, dayKey), dayKey);
  if (!fresh) return null;
  // A review take is not judged on the unit's bar (it must not move the bar): read what it would have counted.
  const barCheck = task.assist === 'none' ? plan.tasks.find((item) => item.key === task.key && item.unitKind) : null;
  const counted = checkCounted || (barCheck && task.review ? Boolean(silverBarTake(silverBarProgress(barCheck, current, dayKey), result).counted) : false);
  const proof = task.assist === 'none' ? (barCheck ? counted : passed) : Boolean(task.mastery) && task.mode === 'cued' && task.tempoPercent >= 100 && passed;
  if (proof) return fresh.due ? refreshed(entry ?? fresh, dayKey) : null;
  // Only a due unit lapses: a review played early (the board's Review button, before the rollout day) misses nothing.
  if (task.review && !passed) return fresh.due ? lapsed(entry ?? fresh, dayKey) : null;
  return null;
}

const defaultBarLabel = (start, end) => (start === end ? `Bar ${start + 1}` : `Bars ${start + 1}-${end + 1}`);
const lowerFirst = (text) => String(text).charAt(0).toLowerCase() + String(text).slice(1);

/**
 * The take's answer in words. `barLabel(start, end)` names measure indices as the page prints them
 * (a score with a pickup numbers it 0, so index + 1 is one bar too many); a surface without the
 * score's numbers leaves it out and gets index + 1.
 */
export function coachFeedback(result, task, { barLabel = defaultBarLabel, bar = null } = {}) {
  if (result?.validity === 'invalid' || result?.status === 'error') return {
    title: 'This take could not be checked', detail: 'Your progress is safe. Try again when the music is ready.', reason: 'operational',
  };
  if (result?.status === 'completed' && !receivedInput(result)) return {
    title: 'No notes were received', detail: 'Check the piano connection, then try when you’re ready. Your progress is safe.', reason: 'no-input',
  };
  // A due review that passed (Stage 4): the unit is fresh again. No coin, no ceremony: reviews pay nothing.
  // A review check is judged on the unit's Silver bar when one is given (`bar`), as its refresh is (`freshnessUpdate`): a take the
  // bar counts, under the allowance included, is still sharp; one it does not count is not.
  const sharp = task.review && task.reason === 'freshness'
    && (bar && task.assist === 'none' ? Boolean(silverBarTake(bar, result).counted) : passedFor(result, task));
  if (sharp) return {
    title: 'Still sharp!', detail: `You can still play ${lowerFirst(barLabel(task.range.start, task.range.end))}.`, reason: 'still-sharp',
  };
  // A review check played whole but not clean enough to stay sharp: the review's own words, never the Silver check's.
  if (task.review && task.reason === 'freshness' && task.assist === 'none'
    && Number.isFinite(result?.criteria?.completeness) && result.criteria.completeness >= (bar?.completeness ?? task.criteria.completeness) - BAR_EPSILON) return {
    title: 'Almost: one more clean run keeps it sharp', detail: 'Play it once more with no wrong notes.', reason: 'review-close',
  };
  if (task.assist === 'none') {
    const bars = lowerFirst(barLabel(task.range.start, task.range.end));
    // `bar` is the unit's Silver bar before this take (`silverBarProgress`): a pass is a take the bar counts, and one
    // check of several says so instead of promising Silver.
    const taken = bar ? silverBarTake(bar, result) : null;
    if (taken?.close) return { title: 'Close: now one with no wrong notes', detail: 'The next one has to be clean.', reason: 'silver-close' };
    if (taken?.counted) {
      // A unit whose Silver was earned under an older bar opens Gold here: the coin is already its own.
      if (taken.met && bar.gated) return { title: 'Gold is open', detail: `You played ${bars} with no wrong notes.`, reason: 'gold-open' };
      if (taken.met) return { title: 'Silver!', detail: taken.counted === 'allowed' ? `Close enough: that one counts. You can play ${bars} on your own.` : `You can play ${bars} on your own.`, reason: 'silver' };
      return taken.counted === 'allowed'
        ? { title: 'Close enough: that one counts', detail: 'Play it once more with no wrong notes.', reason: 'silver-allowed' }
        : { title: 'That one counts', detail: 'Play it once more with no wrong notes.', reason: 'silver-count' };
    }
    if (!taken && passedFor(result, task)) return { title: 'Silver!', detail: `You can play ${bars} on your own.`, reason: 'silver' };
    if ((result?.criteria?.completeness ?? 0) < task.criteria.completeness) {
      const measures = Object.entries(result?.spans ?? {}).filter(([, span]) => span.diagnostics?.missed_notes > 0)
        .map(([id]) => Number(id.replace(/^measure:/, ''))).filter(Number.isInteger);
      const measureIndex = measures.length ? Math.min(...measures) : task.range.start;
      return { title: `${barLabel(measureIndex, measureIndex)} is the tricky spot`, detail: 'Practice that spot, then try again.', reason: 'stopped', bar: measureIndex + 1, measureIndex };
    }
    return { title: 'Almost on your own', detail: 'Aim for fewer extra notes, then try again.', reason: 'notes' };
  }
  const shift = task.mode === 'cued' && !passedFor(result, task) ? entryShiftBeats(result) : 0;
  if (shift) {
    const words = SHIFT_WORDS[Math.abs(shift)];
    return shift > 0
      ? { title: 'Start on the click', detail: `You started ${words} late — start on the click after the count.`, reason: 'entry-late', entryShiftBeats: shift }
      : { title: 'Wait for the click', detail: `You started ${words} early — wait for the click after the count.`, reason: 'entry-early', entryShiftBeats: shift };
  }
  if (task.rhythm) {
    if (passedFor(result, task)) return { title: 'Nice rhythm!', detail: 'You tapped the rhythm with the beat.', reason: 'passed' };
    if ((result?.criteria?.completeness ?? 0) < task.criteria.completeness) return { title: 'A tap went missing', detail: 'Tap once for every X, any key, then try again.', reason: 'coverage' };
    return { title: 'Tap with the click', detail: 'Any key is fine. Line each tap up with its X.', reason: 'timing' };
  }
  if (passedFor(result, task)) return { title: 'Nice work!',
    detail: task.mode === 'cued' ? 'You played the passage with the beat.' : task.mode === 'metronome' ? 'You found the notes with the click playing.' : 'You found all the notes.', reason: 'passed' };
  if ((result?.criteria?.completeness ?? 0) < task.criteria.completeness) return {
    title: 'Let’s find the missing notes', detail: 'Practice a smaller part, then try the passage again.', reason: 'coverage',
  };
  if ((result?.criteria?.cleanliness ?? 0) < task.criteria.cleanliness) return {
    title: 'Work on these notes', detail: 'Take your time and aim for fewer extra notes.', reason: 'notes',
  };
  return { title: 'The notes are there', detail: 'Let’s settle into the beat.', reason: 'timing' };
}

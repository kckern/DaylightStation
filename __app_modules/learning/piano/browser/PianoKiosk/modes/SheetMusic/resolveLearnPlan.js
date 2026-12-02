import sha256 from 'crypto-js/sha256.js';
import { applicableLearnLadder, buildLearnPassages } from './learnRoadmap.js';
import { resolveSheetMusicConfig, SHEET_MUSIC_DEFAULTS } from './sheetMusicConfig.js';
import { normalizeSkipping } from '../../../../../../../shared/music/learnSkipping.mjs';
import { normalizeFreshness } from '../../../../../../../shared/music/learnFreshness.mjs';
import { learnerCertification } from '../../../../../../../shared/music/learnCoach.mjs';
import { partIdForStaff } from '../../../performance/partIdentity.js';

const BLOCKED_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const isObject = (value) => value != null && typeof value === 'object' && !Array.isArray(value);

function mergeSafe(base, override) {
  const result = isObject(base) ? { ...base } : {};
  if (!isObject(override)) return result;
  for (const key of Object.keys(override)) {
    if (BLOCKED_KEYS.has(key)) continue;
    const value = override[key];
    result[key] = isObject(value) && isObject(result[key]) ? mergeSafe(result[key], value)
      : Array.isArray(value) ? value.map((item) => (isObject(item) ? mergeSafe({}, item) : item))
      : value;
  }
  return result;
}

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])]));
}

function printed(measures, index) {
  const value = measures[index]?.number;
  return value == null || value === '' ? String(index + 1) : String(value);
}

/**
 * Bars `start`–`end` (measure indices) by their printed numbers, as `barRangeLabel` words them: a drill
 * on part of a pickup passage is "Pickup + bar 1", never "Bars 1–2". Without the score's measures (or a
 * number) a bar is named by its index + 1.
 */
export function measureRangeLabel(measures, start, end) {
  const list = Array.isArray(measures) ? measures : [];
  return barRangeLabel(printed(list, start), printed(list, end));
}

function decorateSegment(segment, number, measures, ladder) {
  const playableParts = segment.playableParts ?? [];
  return {
    ...segment,
    number,
    label: `Segment ${number}`,
    name: typeof segment.name === 'string' && segment.name.trim() ? segment.name.trim() : null,
    barLabel: barRangeLabel(printed(measures, segment.inMeasure), printed(measures, segment.outMeasure)),
    ladder: applicableLearnLadder(segment.ladder ?? ladder, playableParts),
  };
}

/**
 * The bars a passage covers, as a child reads them. A score numbers its pickup bar 0; nobody says "bar 0",
 * so a range that starts there is "Pickup + bars 1–4" (2026-11-24).
 */
export function barRangeLabel(first, last) {
  const a = String(first ?? '');
  const b = String(last ?? '');
  if (a === '0') {
    if (b === '0') return 'Pickup';
    return b === '1' ? 'Pickup + bar 1' : `Pickup + bars 1–${b}`;
  }
  return a === b ? `Bar ${a}` : `Bars ${a}–${b}`;
}

function generatedSegments(score, passages, ladder) {
  return buildLearnPassages({
    sections: score.sections ?? [], measures: score.measures ?? [], steps: score.steps ?? [], passages,
  }).map((segment, index) => decorateSegment(segment, index + 1, score.measures ?? [], ladder));
}

function authoredSegments(raw, score, ladder) {
  if (!Array.isArray(raw) || !raw.length) return null;
  const measures = score.measures ?? [];
  const seen = new Set();
  const playableFor = (start, end) => {
    const parts = new Set();
    for (let measureIndex = start; measureIndex <= end; measureIndex += 1) {
      const measure = measures[measureIndex];
      for (let stepIndex = measure?.firstStep ?? 0; stepIndex <= (measure?.lastStep ?? -1); stepIndex += 1) {
        for (const note of score.steps?.[stepIndex]?.notes ?? []) {
          const staff = Number.isInteger(note.staff) ? note.staff : 0;
          parts.add(partIdForStaff(staff));
        }
      }
    }
    return [...parts];
  };
  const result = [];
  for (const item of raw) {
    const id = typeof item?.id === 'string' ? item.id.trim() : '';
    const start = Number.isInteger(item?.start) ? item.start : item?.inMeasure;
    const end = Number.isInteger(item?.end) ? item.end : item?.outMeasure;
    if (!id || seen.has(id) || !Number.isInteger(start) || !Number.isInteger(end)
      || start < 0 || end < start || end >= measures.length) return null;
    const playableParts = playableFor(start, end);
    if (!playableParts.length) return null;
    seen.add(id);
    const segmentLadder = Array.isArray(item.ladder) ? resolveSheetMusicConfig({ learn: { ladder: item.ladder } }).learn : null;
    if (segmentLadder?.configFallback) return null;
    const segment = {
      id, order: result.length + 1, inMeasure: start, outMeasure: end,
      printedMeasures: [measures[start]?.number, measures[end]?.number], playableParts,
      name: item.name ?? null,
      authoredLadder: Boolean(segmentLadder),
      ...(segmentLadder ? { ladder: segmentLadder.ladder.map((rung) => (
        rung.mastery || rung.completion === 'tested-out' ? { ...rung, tempoPercent: 100, mastery: true } : rung
      )) } : {}),
    };
    result.push(decorateSegment(segment, result.length + 1, measures, ladder));
  }
  return result;
}

function normalizeTempoMap(score, fallbackBpm) {
  const candidates = Array.isArray(score.tempoMap) ? score.tempoMap
    : Array.isArray(score.tempoEntries) ? score.tempoEntries : [];
  const entries = candidates
    .map((entry) => ({ onsetQuarter: Number(entry?.onsetQuarter), bpm: Number(entry?.bpm) }))
    .filter((entry) => Number.isFinite(entry.onsetQuarter) && entry.onsetQuarter >= 0 && entry.bpm > 0)
    .sort((a, b) => a.onsetQuarter - b.onsetQuarter);
  const scoreTempo = Number(score.tempo);
  if (!entries.length && scoreTempo > 0) entries.push({ onsetQuarter: 0, bpm: scoreTempo });
  if (entries.length) {
    const deduped = [];
    for (const entry of entries) {
      if (deduped.at(-1)?.onsetQuarter === entry.onsetQuarter) deduped[deduped.length - 1] = entry;
      else deduped.push(entry);
    }
    if (deduped[0].onsetQuarter > 0) deduped.unshift({ onsetQuarter: 0, bpm: deduped[0].bpm });
    return { tempoMap: deduped, tempoSource: 'musicxml' };
  }
  return { tempoMap: [{ onsetQuarter: 0, bpm: fallbackBpm }], tempoSource: 'inferred' };
}

const behaviorRung = (rung) => ({
  id: rung.id, parts: rung.parts, effectiveParts: rung.effectiveParts, scope: rung.scope ?? null,
  mode: rung.mode, sets: rung.sets, reps: rung.reps, consecutive: rung.consecutive,
  availability: rung.availability, criteria: rung.criteria, completes: rung.completes,
  completion: rung.completion, tempoPercent: rung.tempoPercent, mastery: rung.mastery,
  tempoPercents: rung.tempoPercents,
});

/**
 * The `user` layer of `resolveLearnPlan` for one learner: the per-user Learn config (`user`, when a host has one) with the
 * learner's own `sheetmusic.learners.<id>` certification over it (`learnerCertification`, today `testOutFirst`). The
 * layer order is unchanged, so a learner's value beats the household's and the piece's, and a userPiece layer beats it.
 * Undefined when there is nothing to layer.
 */
export function learnUserLayer({ user, learners, userId } = {}) {
  const own = learnerCertification(learners, userId);
  if (!own) return user;
  return mergeSafe(isObject(user) ? user : {}, { certification: own });
}

/**
 * Resolve every Learn configuration layer into the one immutable UI/runtime plan.
 *
 * Layers merge in order defaults → category → scoreFile → piece → user → userPiece.
 * `scoreFile` is the admin-approved per-score Learn file (`{ segments?, ladder? }`); it sits under
 * the household `pieces[id]` layer so household config still wins. Arrays (segments, ladder)
 * replace wholesale in `mergeSafe`, so a later layer's segment list never merges by index.
 */
export function resolveLearnPlan({ defaults = SHEET_MUSIC_DEFAULTS.learn, category, scoreFile, piece, user, userPiece, score = {} } = {}) {
  const merged = [defaults, category, scoreFile, piece, user, userPiece].reduce(mergeSafe, {});
  const normalized = resolveSheetMusicConfig({ learn: merged }).learn;
  const authoredLadder = !normalized.configFallback && [
    ...(defaults === SHEET_MUSIC_DEFAULTS.learn ? [] : [defaults]), category, scoreFile, piece, user, userPiece,
  ].some((layer) => isObject(layer) && Object.hasOwn(layer, 'ladder'));
  const configuredLadder = normalized.ladder.map((rung) => ({
    ...rung,
    ...(rung.mastery || rung.completion === 'tested-out' ? { tempoPercent: 100, mastery: true } : {}),
  }));
  const defaultTestOut = configuredLadder.find((rung) => rung.id === 'test-out')
    ?? resolveSheetMusicConfig({}).learn.ladder.find((rung) => rung.id === 'test-out');
  const testOutRaw = mergeSafe(defaultTestOut, merged.testOut);
  const testOut = {
    ...resolveSheetMusicConfig({ learn: { ladder: [testOutRaw] } }).learn.ladder[0],
    id: testOutRaw.id || 'test-out', tempoPercent: 100, mastery: true,
    completion: 'tested-out', availability: 'always', completes: 'passage',
  };
  const ladder = configuredLadder.filter((rung) => rung.id !== 'test-out');
  const tempo = normalizeTempoMap(score, normalized.tempo.fallbackBpm);
  const authored = authoredSegments(merged.segments, score, ladder);
  const segments = (authored ?? generatedSegments(score, normalized.passages, ladder)).map((segment) => ({
    ...segment,
    fingerprint: sha256(JSON.stringify(stable({
      id: segment.id, inMeasure: segment.inMeasure, outMeasure: segment.outMeasure,
      ladder: segment.ladder.map(behaviorRung), testOut: behaviorRung(testOut),
      tempoMap: tempo.tempoMap, tempoSource: tempo.tempoSource,
    }))).toString(),
  }));
  const navigation = { sequential: normalized.navigation.sequential };
  const behavior = {
    navigation,
    segments: segments.map((segment) => ({
      id: segment.id, inMeasure: segment.inMeasure, outMeasure: segment.outMeasure,
      ladder: segment.ladder.map(behaviorRung),
    })),
    ladder: ladder.map(behaviorRung), testOut: behaviorRung(testOut),
    tempoMap: tempo.tempoMap, tempoSource: tempo.tempoSource,
  };
  return Object.freeze({
    revision: sha256(JSON.stringify(stable(behavior))).toString(),
    navigation, segments, ladder, testOut, ...tempo,
    settings: { passages: normalized.passages, tempo: normalized.tempo, feedback: normalized.feedback },
    certification: normalized.certification,
    // Household `goldTempos` / `minBpm`, overridden per piece (`pieces.<scoreId>`) like every Learn setting.
    goldLadder: normalized.goldLadder,
    // Household-only, exactly as the home desk reads it (`sheetmusic.learn.freshness`): the rollout day seeds every
    // piece's old certificates, so a category or piece layer must not move it.
    freshness: normalizeFreshness(defaults?.freshness),
    // Household-only, exactly as the server reads it (`sheetmusic.learn.skipping`): a category or
    // piece layer must not open steps the server would refuse.
    skipping: normalizeSkipping(defaults?.skipping),
    configFallback: normalized.configFallback || (Array.isArray(merged.segments) && authored == null),
    authoredLadder,
  });
}

export default resolveLearnPlan;

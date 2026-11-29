import { isFractionPolicy, judgeTimedOnset, timedReachMs, timedTarget, timedWindowMs } from './timedJudge.js';
import { partIdForStaff } from './partIdentity.js';
import { STALE_NOTE_MS } from '../noteHistory.js';

const MODES = new Set(['free', 'metronome', 'cued']);
const MATCHERS = new Set(['cursor', 'timed', 'held']);
const TERMINAL = new Set(['completed', 'aborted', 'timeout', 'error']);
const SOURCE_KINDS = new Set(['score', 'exercise', 'chart']);
const VALUES = Object.freeze({ whole: 4, half: 2, quarter: 1, eighth: 0.5, '8th': 0.5, 'triplet-8th': 1 / 3, '16th': 0.25, sixteenth: 0.25, '32nd': 0.125 });
const DEFAULT_CUED_BPM = 90;

const unit = (value) => Math.max(0, Math.min(1, Number(value) || 0));
const pitchClassOf = (midi) => ((Number(midi) % 12) + 12) % 12;
const median = (values) => {
  if (!values.length) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const authoredPart = (note) => note.part || (note.hand === 'right' ? 'rh' : note.hand === 'left' ? 'lh' : 'unassigned');
const noteKey = (eventId, part, midi, index) => `${eventId}-${part}-${midi}-${index}`;

function normalizeTempoMap(map, fallbackBpm) {
  if (map != null && !Array.isArray(map)) throw new Error('Assessment tempoMap must be an array');
  const clean = (map || []).map((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error(`Invalid tempo entry at index ${index}`);
    const onsetQuarter = entry.onsetQuarter == null ? 0 : Number(entry.onsetQuarter);
    const bpm = Number(entry.bpm);
    if (!Number.isFinite(onsetQuarter) || onsetQuarter < 0 || !Number.isFinite(bpm) || bpm <= 0) {
      throw new Error(`Invalid tempo entry at index ${index}`);
    }
    return { onsetQuarter, bpm };
  })
    .sort((a, b) => a.onsetQuarter - b.onsetQuarter);
  const result = [];
  for (const entry of clean) {
    const previous = result.at(-1);
    if (previous?.onsetQuarter === entry.onsetQuarter) previous.bpm = entry.bpm;
    else if (previous?.bpm !== entry.bpm) result.push(entry);
  }
  const fallback = Number(fallbackBpm);
  if (!result.length && Number.isFinite(fallback) && fallback > 0) result.push({ onsetQuarter: 0, bpm: fallback });
  else if (result[0]?.onsetQuarter > 0 && Number.isFinite(fallback) && fallback > 0) result.unshift({ onsetQuarter: 0, bpm: fallback });
  return result;
}

export function compileAssessmentExpectation(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Assessment expectation must be an object');
  if (input.events != null && !Array.isArray(input.events)) throw new Error('Assessment events must be an array');
  if (input.activeParts != null && (!Array.isArray(input.activeParts) || input.activeParts.some((part) => typeof part !== 'string' || !part.trim()))) {
    throw new Error('Assessment activeParts must be an array of non-empty strings');
  }
  const sourceKind = input.source?.kind || 'chart';
  const sourceId = input.source?.id == null ? 'anonymous' : String(input.source.id);
  if (!SOURCE_KINDS.has(sourceKind)) throw new Error(`Unsupported assessment source kind: ${sourceKind}`);
  if (!sourceId.trim()) throw new Error('Assessment source id must be non-empty');
  const active = input.activeParts ? new Set(input.activeParts) : null;
  const eventIds = new Set();
  const noteIds = new Set();
  const events = (input.events || []).map((sourceEvent, eventIndex) => {
    if (!sourceEvent || typeof sourceEvent !== 'object' || Array.isArray(sourceEvent)) throw new Error(`Invalid assessment event at index ${eventIndex}`);
    const id = String(sourceEvent.id ?? `event-${eventIndex + 1}`);
    if (!id.trim()) throw new Error(`Assessment event id must be non-empty at index ${eventIndex}`);
    if (eventIds.has(id)) throw new Error(`Duplicate assessment event id: ${id}`);
    eventIds.add(id);
    if (sourceEvent.notes != null && !Array.isArray(sourceEvent.notes)) throw new Error(`Assessment event ${id} notes must be an array`);
    const onsetQuarter = sourceEvent.onsetQuarter == null ? 0 : Number(sourceEvent.onsetQuarter);
    const durationQuarters = sourceEvent.durationQuarters == null ? 0 : Number(sourceEvent.durationQuarters);
    if (!Number.isFinite(onsetQuarter) || onsetQuarter < 0) throw new Error(`Invalid onsetQuarter for assessment event ${id}`);
    if (!Number.isFinite(durationQuarters) || durationQuarters < 0) throw new Error(`Invalid durationQuarters for assessment event ${id}`);
    const notes = (sourceEvent.notes || []).map((sourceNote, noteIndex) => {
      if (!sourceNote || typeof sourceNote !== 'object' || Array.isArray(sourceNote)) throw new Error(`Invalid note in assessment event ${id}`);
      const midi = Number(sourceNote.midi);
      if (!Number.isInteger(midi) || midi < 0 || midi > 127) throw new Error(`Invalid MIDI note in assessment event ${id}`);
      const part = authoredPart(sourceNote);
      if (typeof part !== 'string' || !part.trim()) throw new Error(`Invalid part in assessment event ${id}`);
      const noteId = String(sourceNote.id ?? noteKey(id, part, midi, noteIndex + 1));
      if (!noteId.trim()) throw new Error(`Assessment note id must be non-empty in event ${id}`);
      if (noteIds.has(noteId)) throw new Error(`Duplicate assessment note id: ${noteId}`);
      noteIds.add(noteId);
      const note = { id: noteId, midi, part };
      if (sourceNote.durationQuarters != null && Number.isFinite(Number(sourceNote.durationQuarters))) note.durationQuarters = Number(sourceNote.durationQuarters);
      if (Number.isInteger(sourceNote.staff) && sourceNote.staff >= 0) note.staff = sourceNote.staff;
      // Held on through a tie: `durationQuarters` already runs to the tie's end (compileScoreExpectation).
      if (sourceNote.tied === true) note.tied = true;
      if (sourceNote.measureIndex != null && Number.isFinite(Number(sourceNote.measureIndex))) note.measureIndex = Number(sourceNote.measureIndex);
      else if (sourceNote.measure != null && Number.isFinite(Number(sourceNote.measure))) note.measure = Number(sourceNote.measure);
      return Object.freeze(note);
    }).filter((note) => !active || active.has(note.part));
    return Object.freeze({
      id,
      onsetQuarter,
      durationQuarters,
      spanId: sourceEvent.spanId == null ? null : String(sourceEvent.spanId),
      notes: Object.freeze(notes),
    });
  }).sort((a, b) => a.onsetQuarter - b.onsetQuarter);
  const source = Object.freeze({ kind: sourceKind, id: sourceId, revision: input.source?.revision == null ? null : String(input.source.revision) });
  const tempoMap = Object.freeze(normalizeTempoMap(input.tempoMap, input.bpm).map((entry) => Object.freeze(entry)));
  const measureMap = Object.freeze((input.measureMap ?? [])
    .filter((entry) => Number.isInteger(entry.index) && entry.index >= 0
      && Number.isFinite(entry.onsetQuarter) && entry.onsetQuarter >= 0
      && Number.isFinite(entry.durationQuarters) && entry.durationQuarters > 0)
    .map(({ index, onsetQuarter, durationQuarters }) => Object.freeze({ index, onsetQuarter, durationQuarters }))
    .sort((a, b) => a.onsetQuarter - b.onsetQuarter));
  return Object.freeze({
    version: 1,
    source,
    events: Object.freeze(events),
    tempoMap,
    measureMap,
  });
}

export function compileScoreExpectation({ notes = [], source, tempoMap, fallbackBpm, activeParts, range, measureMap } = {}) {
  const groups = new Map();
  const tiedAttacks = new Map();
  const ordered = [...notes].filter(Boolean).sort((a, b) => (Number(a.onsetQuarter) || 0) - (Number(b.onsetQuarter) || 0));
  for (const scoreNote of ordered) {
    const measure = Number(scoreNote.measureIndex ?? scoreNote.measure);
    const onset = Number(scoreNote.onsetQuarter) || 0;
    const duration = Math.max(0, Number(scoreNote.durationQuarters) || 0);
    const staff = Number.isInteger(scoreNote.staff) ? scoreNote.staff : 0;
    const tieKey = `${staff}:${scoreNote.voice ?? ''}:${Number(scoreNote.midi)}`;
    if (scoreNote.tie === 'stop' || scoreNote.tie === 'both') {
      const attack = tiedAttacks.get(tieKey);
      if (attack) {
        attack.note.durationQuarters = Math.max(attack.note.durationQuarters, onset + duration - attack.onset);
        attack.note.tied = true;
        attack.event.durationQuarters = Math.max(attack.event.durationQuarters, attack.note.durationQuarters);
      }
      if (scoreNote.tie === 'stop') tiedAttacks.delete(tieKey);
      continue;
    }
    if (range && Number.isFinite(measure) && (measure < range.start || measure > range.end)) continue;
    const key = onset.toFixed(6);
    const event = groups.get(key) || { onsetQuarter: onset, durationQuarters: 0, spanId: Number.isFinite(measure) ? `measure:${measure}` : null, notes: [] };
    event.durationQuarters = Math.max(event.durationQuarters, duration);
    if (!scoreNote.rest && Number.isFinite(Number(scoreNote.midi))) {
      const note = { ...scoreNote, midi: Number(scoreNote.midi), durationQuarters: duration, part: partIdForStaff(staff) };
      event.notes.push(note);
      if (scoreNote.tie === 'start') tiedAttacks.set(tieKey, { event, note, onset });
    }
    groups.set(key, event);
  }
  return compileAssessmentExpectation({ source: { kind: 'score', id: source?.id || 'score', revision: source?.revision ?? null }, events: [...groups.values()], tempoMap: normalizeTempoMap(tempoMap, fallbackBpm), activeParts, measureMap });
}

export function prepareExerciseAssessment({ instance, mode = 'free', purpose = 'practice', requirement = null, activeParts } = {}) {
  if (!instance) throw new Error('prepareExerciseAssessment requires an exercise instance');
  if (!MODES.has(mode)) throw new Error(`Unsupported assessment mode: ${mode}`);
  if (requirement?.mode && requirement.mode !== mode) {
    throw new Error(`Exercise assessment mode ${mode} does not match requirement mode ${requirement.mode}`);
  }
  let onsetQuarter = 0;
  const events = (instance.events || []).map((event, index) => {
    const value = event.durationQuarters ?? VALUES[event.value];
    const needsAuthoredSpacing = (instance.events || []).length > 1;
    if (mode === 'cued' && !Number.isFinite(value) && (event.value != null || needsAuthoredSpacing)) {
      throw new Error(`Unrecognized exercise note value in cued mode: ${event.value}`);
    }
    const durationQuarters = Number.isFinite(value) ? value : 0;
    const eventOnset = Number.isFinite(Number(event.onsetQuarter)) ? Number(event.onsetQuarter) : onsetQuarter;
    const compiled = { id: event.id ?? `event-${index + 1}`, onsetQuarter: eventOnset, durationQuarters, spanId: event.spanId ?? 'exercise:1', notes: event.notes || [] };
    onsetQuarter = Math.max(onsetQuarter, eventOnset + durationQuarters);
    return compiled;
  });
  const bpm = Number(requirement?.gates?.pace?.target_bpm ?? instance.tempo?.start_bpm
    ?? (mode === 'cued' && (instance.events || []).length === 1 ? DEFAULT_CUED_BPM : NaN));
  const matcher = mode === 'cued' ? 'timed' : instance.ordering === 'any' ? 'held' : 'cursor';
  if (mode === 'cued' && !(bpm > 0)) throw new Error('Cued assessment requires a usable tempo');
  if (mode !== 'cued' && requirement?.rubric?.criteria?.placement != null) throw new Error('Placement cannot be required for an untimed attempt');
  if (mode !== 'cued' && requirement?.gates?.pace) throw new Error('A pace gate requires cued mode');
  const meter = /^(\d+)\/(\d+)$/.exec(instance.meter ?? '');
  const barQuarters = meter && Number(meter[1]) * 4 / Number(meter[2]);
  const measureMap = [];
  if (Number.isFinite(barQuarters) && barQuarters > 0) {
    for (let index = 0; index * barQuarters < onsetQuarter; index += 1) {
      measureMap.push({ index, onsetQuarter: index * barQuarters, durationQuarters: barQuarters });
    }
  }
  const expectation = compileAssessmentExpectation({ source: { kind: 'exercise', id: instance.id, revision: instance.revision ?? null }, events, bpm, activeParts, measureMap });
  const generatedRequirement = requirement || {
    exercise_id: instance.id, mode, required_passes: 1,
    rubric: { id: 'exercise-pass-v2', version: '2', criteria: { completeness: 1, cleanliness: 1, ...(mode === 'cued' ? { placement: 0.8 } : {}) } },
    ...(mode === 'cued' ? { gates: { pace: { target_bpm: bpm } } } : {}),
  };
  return { expectation, matcher, mode, purpose, requirement: generatedRequirement };
}

function tempoAtQuarter(map, quarter) {
  let active = map[0]?.bpm ?? null;
  for (const entry of map) {
    if (entry.onsetQuarter > quarter) break;
    active = entry.bpm;
  }
  return active;
}

const CRITERIA = new Set(['completeness', 'cleanliness', 'placement']);

function effectiveCriterionWeights(config, matcher) {
  const requested = { ...(config.requirement?.rubric?.weights || {}), ...(config.grading?.weights || {}) };
  for (const [name, value] of Object.entries(requested)) {
    if (!CRITERIA.has(name) || !Number.isFinite(value) || value < 0) throw new Error(`Invalid rubric weight: ${name}`);
  }
  if (matcher !== 'timed' && Object.hasOwn(requested, 'placement')) throw new Error('Placement cannot be weighted for an untimed attempt');
  const weights = { completeness: 1, cleanliness: 1, ...(matcher === 'timed' ? { placement: 1 } : {}), ...requested };
  if (!Object.values(weights).some((value) => value > 0)) throw new Error('Rubric criteria weights must include a positive value');
  return weights;
}

function validatePartWeights(config, expectation) {
  const requested = config.grading?.part_weights || config.requirement?.rubric?.part_weights;
  if (!requested) return;
  if (typeof requested !== 'object' || Array.isArray(requested)) throw new Error('Part weights must be an object');
  for (const [part, value] of Object.entries(requested)) {
    if (!Number.isFinite(value) || value < 0) throw new Error(`Invalid part weight: ${part}`);
  }
  const parts = [...new Set(expectation.events.flatMap((event) => event.notes.map((note) => note.part)))];
  if (parts.length && !parts.some((part) => (requested[part] ?? 1) > 0)) throw new Error('Part weights must include a positive active part');
}

function skipEmpty(events, index) {
  let cursor = index;
  while (cursor < events.length && events[cursor].notes.length === 0) cursor += 1;
  return cursor;
}

export function createAssessmentAttempt(config = {}) {
  const expectation = compileAssessmentExpectation(config.expectation || {});
  const mode = config.mode || (config.matcher === 'timed' ? 'cued' : 'free');
  const matcher = config.matcher || (mode === 'cued' ? 'timed' : 'cursor');
  if (!MODES.has(mode) || !MATCHERS.has(matcher)) throw new Error('Unsupported assessment matcher or mode');
  if (matcher === 'timed' && mode !== 'cued') throw new Error('Timed matching requires cued mode');
  if (mode === 'cued' && matcher !== 'timed') throw new Error('Cued mode requires timed matching');
  if (matcher === 'timed' && expectation.tempoMap[0]?.onsetQuarter !== 0) throw new Error('Timed assessment requires a usable tempo from onset zero');
  if (matcher !== 'timed' && config.requirement?.rubric?.criteria?.placement != null) throw new Error('Placement cannot be required for an untimed attempt');
  effectiveCriterionWeights(config, matcher);
  validatePartWeights(config, expectation);
  const policy = {
    matchWindowMs: 220, missWindowMs: 420, timingToleranceMs: 80, timingWindowMs: 320, wrongWindow: 24,
    ...(config.requirement?.policy ?? {}),
    ...(config.policy ?? {}),
  };
  if (policy.pitchClass === true && matcher !== 'held') throw new Error('Pitch-class matching requires a held attempt');
  if (policy.bassPitchClass !== undefined && policy.pitchClass !== true) throw new Error('Bass pitch-class requires pitch-class matching');
  if (policy.bassPitchClass !== undefined && (!Number.isInteger(policy.bassPitchClass) || policy.bassPitchClass < 0 || policy.bassPitchClass > 11)) {
    throw new Error('Bass pitch-class must be an integer from 0 to 11');
  }
  return {
    expectation, matcher, mode, purpose: config.purpose || 'practice', requirement: config.requirement || null,
    grading: config.grading || {}, policy,
    status: 'prepared', startedAt: null, originQuarter: 0, leadInMs: 0, clock: config.clock ?? null,
    cursor: skipEmpty(expectation.events, 0), hits: {}, wrong: [], ignored: [], misses: [], lapsed: [], responses: [], closedSpans: [], musicalInput: false,
    heldWrongLatched: false,
  };
}

export function startAssessmentAttempt(attempt, { time, originQuarter = 0, leadInMs = 0, clock = null } = {}) {
  if (attempt.status !== 'prepared') return attempt;
  if (!Number.isFinite(time)) throw new Error('Assessment start requires a numeric time');
  if (!Number.isFinite(originQuarter) || originQuarter < 0) throw new Error('Assessment originQuarter must be a non-negative number');
  if (!Number.isFinite(leadInMs) || leadInMs < 0) throw new Error('Assessment leadInMs must be a non-negative number');
  if ((clock ?? attempt.clock) != null && (typeof (clock ?? attempt.clock) !== 'string' || !(clock ?? attempt.clock).trim())) {
    throw new Error('Assessment clock must be a non-empty string');
  }
  const started = { ...attempt, status: 'running', startedAt: time, originQuarter, leadInMs, clock: clock ?? attempt.clock };
  return pendingNotes(started).length ? started : { ...started, status: 'completed' };
}

function ignored(attempt, reason, event) {
  return { attempt: { ...attempt, ignored: [...attempt.ignored, { reason, ...event }] }, event: { type: 'ignored', reason } };
}

function eventTime(attempt, event) {
  if (typeof event === 'number') return { midi: event, time: null, clock: null };
  return { midi: Number(event?.midi ?? event?.note), time: event?.time ?? event?.atMs ?? null, clock: event?.clock ?? null, held: event?.held };
}

function pendingNotes(attempt) {
  const result = [];
  for (const event of attempt.expectation.events) for (const note of event.notes) if (!attempt.hits[note.id] && !attempt.misses.includes(note.id)) result.push({ event, note });
  return result;
}

function completeIfDone(attempt, events) {
  if (pendingNotes(attempt).length) return { attempt, events };
  const completed = { ...attempt, status: 'completed' };
  return { attempt: completed, events: [...events, { type: 'attempt_complete' }] };
}

/**
 * A tied note struck again while the tie still holds it (owner, 2026-11-24): the held quarter
 * of an eighth-tied-to-a-quarter is judged with the eighth, so striking it again is neither
 * asked for nor wrong. Only a note already struck counts, and only on its own pitch.
 *
 * Untimed (`index`/`current`): while the tie reaches the cursor's position and nothing there
 * has been struck yet. Timed (`time`): while the clock is inside the tie.
 */
function tieRestrike(attempt, midi, { index = null, current = null, time = null } = {}) {
  const events = attempt.expectation.events;
  const currentStarted = current ? current.notes.some((note) => attempt.hits[note.id]) : false;
  for (let i = 0; i < events.length; i += 1) {
    const event = events[i];
    if (index != null && i >= index) break;
    for (const note of event.notes) {
      if (!note.tied || note.midi !== midi || !attempt.hits[note.id]) continue;
      const end = event.onsetQuarter + (note.durationQuarters ?? 0);
      if (current) {
        if (end > current.onsetQuarter || (end === current.onsetQuarter && !currentStarted)) return true;
      } else if (Number.isFinite(time)) {
        const startMs = timedTarget(attempt, event);
        const endMs = timedTarget(attempt, { onsetQuarter: end });
        if (time >= startMs && time <= endMs) return true;
      }
    }
  }
  return false;
}

function observeTimed(attempt, input) {
  const fraction = isFractionPolicy(attempt.policy);
  const judged = judgeTimedOnset(attempt, { midi: input.midi, time: input.time });
  const event = judged.eventId == null ? null : attempt.expectation.events.find((candidate) => candidate.id === judged.eventId);
  if (judged.verdict === 'wrong' && tieRestrike(attempt, input.midi, { time: input.time })) return ignored(attempt, 'tie_restrike', { midi: input.midi, time: input.time });
  if (judged.verdict === 'wrong') {
    const record = { midi: input.midi, time: input.time, spanId: event?.spanId ?? null, eventId: judged.eventId };
    if (fraction && Number.isFinite(judged.driftMs)) record.driftMs = judged.driftMs;
    return {
      attempt: { ...attempt, musicalInput: true, wrong: [...attempt.wrong, record] },
      event: { type: 'wrong', midi: input.midi, eventId: judged.eventId },
    };
  }
  const offbeat = judged.verdict === 'early' || judged.verdict === 'late' ? judged.verdict : null;
  const hits = { ...attempt.hits };
  for (const noteId of judged.noteIds) {
    hits[noteId] = fraction
      ? { time: input.time, driftMs: judged.driftMs, windowMs: judged.windowMs, ...(offbeat ? { offbeat } : {}) }
      : { time: input.time, driftMs: judged.driftMs };
  }
  const next = { ...attempt, musicalInput: true, hits, responses: [...attempt.responses, Math.max(0, judged.driftMs)] };
  const onsetComplete = event.notes.every((note) => hits[note.id]);
  const emitted = offbeat
    ? { type: 'offbeat', eventId: event.id, noteIds: judged.noteIds, driftMs: judged.driftMs, side: offbeat }
    : { type: onsetComplete ? 'onset_complete' : 'hit', eventId: event.id, noteIds: judged.noteIds, driftMs: judged.driftMs };
  const completed = completeIfDone(next, [emitted]);
  return { attempt: completed.attempt, event: completed.events[0], events: completed.events };
}

/**
 * Hands-together grading from the held-key set. Only a newly pressed key can be
 * right or wrong: releases and keys still down from earlier notes say nothing.
 * A position across both hands completes when all its notes, each struck since
 * the cursor arrived, are down at the same moment.
 */
function observeConcurrentHeld(attempt, input, held, index, current, baseline) {
  const carried = [...(baseline ?? [])];
  const previous = new Set([...(attempt.heldLast ?? []), ...carried]);
  // A lost note-off leaves the key in the held set, so a changed note-on time is
  // the only sign of a re-strike.
  const stamps = Object.fromEntries([...held].map((midi) => [midi, input.held instanceof Map ? input.held.get(midi)?.timestamp : undefined])
    .filter(([, stamp]) => stamp !== undefined));
  const restruck = (midi) => stamps[midi] !== undefined && attempt.heldStamps?.[midi] !== undefined && stamps[midi] !== attempt.heldStamps[midi];
  const pressed = [...held].filter((midi) => !previous.has(midi) || restruck(midi));
  const owed = new Set(current.notes.filter((note) => !attempt.hits[note.id]).map((note) => note.midi));
  const fresh = {};
  for (const [midi, pressedAt] of Object.entries(attempt.heldFresh ?? {})) {
    // The piano layer forgets a key after STALE_NOTE_MS with no note-off, so a
    // long-held key leaving the set is not evidence that it was lifted.
    const expired = Number.isFinite(input.time) && input.time - pressedAt >= STALE_NOTE_MS;
    if (held.has(Number(midi)) || expired) fresh[midi] = pressedAt;
  }
  for (const midi of pressed) if (owed.has(midi)) fresh[midi] = input.time;
  const wrongPresses = pressed.filter((midi) => !owed.has(midi) && !tieRestrike(attempt, midi, { index, current }));
  const wrong = wrongPresses.map((midi) => ({ midi, time: input.time, spanId: current.spanId, eventId: current.id }));
  const wrongEvents = wrongPresses.map((midi) => ({ type: 'wrong', eventId: current.id, midi }));
  const next = {
    ...attempt,
    musicalInput: attempt.musicalInput || pressed.length > 0,
    wrong: [...attempt.wrong, ...wrong],
    heldLast: [...new Set([...held, ...carried])],
    heldStamps: stamps,
    heldFresh: fresh,
  };
  const multiPart = new Set(current.notes.map((note) => note.part).filter(Boolean)).size > 1;
  const ready = multiPart
    ? current.notes.every((note) => attempt.hits[note.id] || fresh[note.midi] !== undefined)
    : pressed.some((midi) => owed.has(midi));
  if (!ready) {
    if (wrongEvents.length) return { attempt: next, event: wrongEvents[0], events: wrongEvents };
    if (pressed.length) return { attempt: next, event: { type: 'partial', eventId: current.id, held: [...held] } };
    return ignored(next, 'held_released', { time: input.time });
  }
  const matches = current.notes.filter((note) => !attempt.hits[note.id] && (multiPart || pressed.includes(note.midi)));
  const hits = { ...attempt.hits };
  for (const note of matches) hits[note.id] = { time: input.time };
  const onsetComplete = current.notes.every((note) => hits[note.id]);
  const cursor = onsetComplete ? skipEmpty(attempt.expectation.events, index + 1) : index;
  const response = Number.isFinite(input.time) ? Math.max(0, input.time - (attempt.lastOnsetAt ?? attempt.startedAt)) : null;
  const advanced = {
    ...next, hits, cursor,
    heldFresh: onsetComplete ? {} : fresh,
    lastOnsetAt: onsetComplete && Number.isFinite(input.time) ? input.time : attempt.lastOnsetAt,
    responses: response == null ? attempt.responses : [...attempt.responses, response],
  };
  const hitEvents = [{ type: onsetComplete ? 'onset_complete' : 'hit', eventId: current.id, noteIds: matches.map((note) => note.id) }];
  if (onsetComplete && current.spanId !== attempt.expectation.events[cursor]?.spanId) hitEvents.push({ type: 'span_complete', spanId: current.spanId });
  const completed = completeIfDone(advanced, [...wrongEvents, ...hitEvents]);
  return { attempt: completed.attempt, event: completed.events[0], events: completed.events };
}

export function observeAssessment(attempt, midiOrHeldEvent) {
  if (attempt.status === 'prepared') return ignored(attempt, 'before_start', {});
  if (TERMINAL.has(attempt.status)) return { attempt, event: { type: 'ignored', reason: 'terminated' } };
  if (attempt.status !== 'running') return ignored(attempt, 'not_running', {});
  const input = eventTime(attempt, midiOrHeldEvent);
  if (attempt.clock != null && input.clock == null) return ignored(attempt, 'missing_clock', input);
  if (attempt.clock != null && input.clock !== attempt.clock) return ignored(attempt, 'wrong_clock', input);
  // A held set is useful to the cursor/chord matchers, but cannot represent
  // an attack on the timed clock. Never charge NaN as a child's wrong pitch.
  if (attempt.matcher === 'timed' && (!Number.isInteger(input.midi) || input.midi < 0 || input.midi > 127)) {
    const failed = finalizeAssessmentAttempt(attempt, { status: 'error' });
    return {
      attempt: { ...failed, result: { ...failed.result, validity: 'invalid', error: 'timed-onset-required' } },
      event: { type: 'integrity_error', reason: 'timed-onset-required' },
    };
  }
  if (!Number.isFinite(input.midi) && !input.held) return ignored(attempt, 'invalid_input', input);
  if (attempt.matcher === 'timed' && !Number.isFinite(input.time)) return ignored(attempt, 'missing_time', input);
  if (Number.isFinite(input.time) && input.time < attempt.startedAt) return ignored(attempt, 'before_start', input);

  if (attempt.matcher === 'timed') return observeTimed(attempt, input);

  const index = skipEmpty(attempt.expectation.events, attempt.cursor);
  const current = attempt.expectation.events[index];
  if (!current) {
    const completed = completeIfDone(attempt, []);
    return { attempt: completed.attempt, event: completed.events.at(-1) || { type: 'ignored', reason: 'complete' } };
  }
  const heldPitches = input.held ? new Set(input.held instanceof Map ? input.held.keys() : input.held) : null;
  if (attempt.matcher === 'held' && heldPitches) {
    if (heldPitches.size === 0) {
      return { attempt: { ...attempt, heldWrongLatched: false }, event: { type: 'ignored', reason: 'held_released' } };
    }
    const pitchClass = attempt.policy.pitchClass === true;
    const expectedPitches = new Set(current.notes.map((note) => note.midi));
    const expectedKeys = pitchClass
      ? new Set([...expectedPitches].map(pitchClassOf))
      : expectedPitches;
    const heldKeys = pitchClass
      ? new Set([...heldPitches].map(pitchClassOf))
      : heldPitches;
    const containsExpected = [...expectedKeys].every((key) => heldKeys.has(key));
    const bassPitchClass = attempt.policy.bassPitchClass;
    const bassMatches = bassPitchClass === undefined
      || (heldPitches.size > 0 && pitchClassOf(Math.min(...heldPitches)) === bassPitchClass);
    const exact = containsExpected && bassMatches && (attempt.policy.allowExtras || heldKeys.size === expectedKeys.size);
    if (!exact) {
      const onlyExpected = [...heldKeys].every((key) => expectedKeys.has(key));
      if (onlyExpected && heldKeys.size < expectedKeys.size) {
        return {
          attempt: { ...attempt, musicalInput: true, heldWrongLatched: false },
          event: { type: 'partial', eventId: current.id, held: [...heldPitches] },
        };
      }
      if (attempt.heldWrongLatched) return { attempt, event: { type: 'ignored', reason: 'held_wrong_latched' } };
      const wrongMidi = [...heldPitches].find((midi) => !expectedKeys.has(pitchClass ? pitchClassOf(midi) : midi))
        // Correct pitch classes with an incorrect inversion have no foreign
        // note to point at. The lowest held note is the fact that violates the
        // explicit bass policy, so that is the useful feedback target.
        ?? Math.min(...heldPitches);
      return {
        attempt: { ...attempt, musicalInput: true, heldWrongLatched: true, wrong: [...attempt.wrong, { midi: wrongMidi, time: input.time, spanId: current.spanId, eventId: current.id }] },
        event: { type: 'wrong', eventId: current.id, midi: wrongMidi },
      };
    }
  }
  if (attempt.matcher === 'cursor' && attempt.policy.requireConcurrentOnset === true && heldPitches) {
    return observeConcurrentHeld(attempt, input, heldPitches, index, current, midiOrHeldEvent?.baseline);
  }
  const matches = current.notes.filter((note) => !attempt.hits[note.id] && (heldPitches
    ? (attempt.policy.pitchClass === true ? [...heldPitches].some((midi) => pitchClassOf(midi) === pitchClassOf(note.midi)) : heldPitches.has(note.midi))
    : note.midi === input.midi));
  if (matches.length) {
    const hits = { ...attempt.hits };
    for (const note of matches) hits[note.id] = { time: input.time };
    const onsetComplete = current.notes.every((note) => hits[note.id]);
    const cursor = onsetComplete ? skipEmpty(attempt.expectation.events, index + 1) : index;
    const response = Number.isFinite(input.time) ? Math.max(0, input.time - (attempt.lastOnsetAt ?? attempt.startedAt)) : null;
    const next = { ...attempt, musicalInput: true, heldWrongLatched: false, hits, cursor, lastOnsetAt: onsetComplete && Number.isFinite(input.time) ? input.time : attempt.lastOnsetAt, responses: response == null ? attempt.responses : [...attempt.responses, response] };
    const events = [{ type: onsetComplete ? 'onset_complete' : 'hit', eventId: current.id, noteIds: matches.map((note) => note.id) }];
    if (onsetComplete && current.spanId !== attempt.expectation.events[cursor]?.spanId) events.push({ type: 'span_complete', spanId: current.spanId });
    const completed = completeIfDone(next, events);
    return { attempt: completed.attempt, event: completed.events[0], events: completed.events };
  }
  const restruck = heldPitches
    ? heldPitches.size > 0 && [...heldPitches].every((midi) => tieRestrike(attempt, midi, { index, current }))
    : tieRestrike(attempt, input.midi, { index, current });
  if (restruck) return ignored(attempt, 'tie_restrike', { midi: input.midi, time: input.time });
  const pitches = current.notes.map((note) => note.midi);
  const plausible = heldPitches ? heldPitches.size > 0 : pitches.some((midi) => Math.abs(midi - input.midi) <= attempt.policy.wrongWindow);
  return plausible
    ? { attempt: { ...attempt, musicalInput: true, wrong: [...attempt.wrong, { midi: input.midi, time: input.time, spanId: current.spanId, eventId: current.id }] }, event: { type: 'wrong', eventId: current.id, midi: input.midi } }
    : ignored(attempt, 'implausible_pitch', input);
}

/** A press before the run could start, kept as evidence when the run ends without one. */
export function recordStrayPress(attempt, { midi, time }) {
  const current = attempt.expectation.events[skipEmpty(attempt.expectation.events, attempt.cursor)];
  return { ...attempt, musicalInput: true,
    wrong: [...attempt.wrong, { midi, time, spanId: current?.spanId ?? null, eventId: current?.id ?? null }] };
}

export function advanceAssessment(attempt, time) {
  if (attempt.status !== 'running' || attempt.matcher !== 'timed') return { attempt, events: [] };
  const misses = [...attempt.misses];
  const events = [];
  if (!isFractionPolicy(attempt.policy)) {
    for (const { event, note } of pendingNotes(attempt)) {
      if (time > timedTarget(attempt, event) + attempt.policy.missWindowMs) {
        misses.push(note.id);
        events.push({ type: 'miss', eventId: event.id, noteId: note.id });
      }
    }
    if (!events.length) return { attempt, events };
    return completeIfDone({ ...attempt, misses }, events);
  }
  // Fraction policy: a note lapses when its window closes unclaimed (it can
  // still be claimed late) and is finally missed once its reach has passed.
  const lapsed = [...(attempt.lapsed || [])];
  attempt.expectation.events.forEach((event, index) => {
    const open = event.notes.filter((note) => !attempt.hits[note.id] && !attempt.misses.includes(note.id));
    if (!open.length) return;
    const target = timedTarget(attempt, event);
    const reach = timedReachMs(attempt, index);
    const window = timedWindowMs(attempt, index);
    for (const note of open) {
      if (time > target + reach) {
        misses.push(note.id);
        events.push({ type: 'miss', eventId: event.id, noteId: note.id });
      } else if (time > target + window && !lapsed.includes(note.id)) {
        lapsed.push(note.id);
        events.push({ type: 'lapse', eventId: event.id, noteId: note.id });
      }
    }
  });
  if (!events.length) return { attempt, events };
  return completeIfDone({ ...attempt, misses, lapsed }, events);
}

export function closeAssessmentSpan(attempt, spanId, time) {
  if (attempt.result || ['aborted', 'timeout', 'error'].includes(attempt.status)) return { attempt, events: [] };
  const misses = [...attempt.misses];
  const events = [];
  for (const { event, note } of pendingNotes(attempt)) if (event.spanId === spanId) { misses.push(note.id); events.push({ type: 'miss', eventId: event.id, noteId: note.id, time }); }
  const next = { ...attempt, misses, closedSpans: [...new Set([...attempt.closedSpans, spanId])] };
  const spanResult = finalizeAssessmentAttempt(next, { status: 'completed' }).result?.spans?.[spanId] ?? null;
  return { attempt: next, events: [...events, { type: 'span_complete', spanId, result: spanResult }] };
}

function attribution(attempt, wrong) {
  const current = attempt.expectation.events.find((event) => event.id === wrong.eventId)
    || attempt.expectation.events.find((event) => event.spanId === wrong.spanId)
    || attempt.expectation.events[attempt.cursor];
  if (!current?.notes.length || !Number.isFinite(wrong.midi)) return { ambiguous: true };
  let distance = Infinity;
  let nearest = [];
  for (const note of current.notes) {
    const d = Math.abs(note.midi - wrong.midi);
    if (d < distance) { distance = d; nearest = [note.part]; } else if (d === distance && !nearest.includes(note.part)) nearest.push(note.part);
  }
  if (nearest.length === 1) return { part: nearest[0] };
  return { ambiguous: true };
}

function fixedPlacement(attempt, notes) {
  const drifts = notes.map((note) => attempt.hits[note.id]?.driftMs).filter(Number.isFinite);
  return drifts.length ? drifts.reduce((sum, drift) => sum + unit(1 - Math.max(0, Math.abs(drift) - attempt.policy.timingToleranceMs) / attempt.policy.timingWindowMs), 0) / drifts.length : 0;
}

// Fraction policy: 1 inside ±(share × the event's window), linear to 0 at the
// window edge. The share is 0.4 unless the policy names its own
// (`placementFullCreditShare`, 0 < share < 1): Learn's slowed steps use a wider
// one, because a child several notes into a new piece who sits a steady fifth
// of a beat off the click is playing WITH the beat for that stage.
//
// An off-beat (early/late) claim earns 0, except the take's FIRST one in
// score order, which earns half: one stumble in a passage a child
// otherwise played with the beat should not fail the take on timing alone.
// "First" is over the whole expectation, so a span slice forgives the same
// note the whole take does.
const PLACEMENT_FULL_CREDIT_SHARE = 0.4;
function fullCreditShare(policy) {
  const share = Number(policy?.placementFullCreditShare);
  return policy?.placementFullCreditShare != null && Number.isFinite(share) && share > 0 && share < 1 ? share : PLACEMENT_FULL_CREDIT_SHARE;
}
const FORGIVEN_OFFBEAT_CREDIT = 0.5;
function forgivenOffbeatNoteId(attempt) {
  for (const event of attempt.expectation.events) {
    for (const note of event.notes) {
      const hit = attempt.hits[note.id];
      if (hit?.offbeat && Number.isFinite(hit.driftMs)) return note.id;
    }
  }
  return null;
}
function fractionPlacement(attempt, notes) {
  const scored = notes.map((note) => ({ id: note.id, hit: attempt.hits[note.id] })).filter(({ hit }) => hit && Number.isFinite(hit.driftMs));
  if (!scored.length) return 0;
  const forgiven = forgivenOffbeatNoteId(attempt);
  const share = fullCreditShare(attempt.policy);
  return scored.reduce((sum, { id, hit }) => {
    if (hit.offbeat) return sum + (id === forgiven ? FORGIVEN_OFFBEAT_CREDIT : 0);
    if (!(hit.windowMs > 0)) return sum;
    const tolerance = share * hit.windowMs;
    return sum + unit(1 - Math.max(0, Math.abs(hit.driftMs) - tolerance) / (hit.windowMs - tolerance));
  }, 0) / scored.length;
}

function resultSlice(attempt, notes, wrongCount) {
  const matched = notes.filter((note) => attempt.hits[note.id]).length;
  const expected = notes.length;
  const placement = isFractionPolicy(attempt.policy) ? fractionPlacement(attempt, notes) : fixedPlacement(attempt, notes);
  return {
    criteria: { completeness: expected ? matched / expected : 1, cleanliness: matched + wrongCount ? matched / (matched + wrongCount) : (expected ? 0 : 1), ...(attempt.matcher === 'timed' ? { placement } : {}) },
    diagnostics: { expected_notes: expected, matched_notes: matched, wrong_notes: wrongCount, missed_notes: expected - matched },
  };
}

function offbeatDiagnostics(attempt, notes) {
  const claims = notes.map((note) => attempt.hits[note.id]).filter(Boolean);
  const early = claims.filter((hit) => hit.offbeat === 'early').length;
  const late = claims.filter((hit) => hit.offbeat === 'late').length;
  const drift = median(claims.map((hit) => hit.driftMs).filter(Number.isFinite));
  return { offbeat_notes: early + late, early_notes: early, late_notes: late, ...(Number.isFinite(drift) ? { median_drift_ms: drift } : {}) };
}

export function finalizeAssessmentAttempt(attempt, { status = 'completed' } = {}) {
  if (attempt.result) return attempt;
  if (!TERMINAL.has(status)) throw new Error(`Unsupported terminal status: ${status}`);
  if (status === 'completed' && attempt.status === 'prepared') throw new Error('A completed assessment attempt must be started first');
  if (status !== 'completed') {
    const notes = attempt.expectation.events.flatMap((event) => event.notes);
    const matched = notes.filter((note) => attempt.hits[note.id]).length;
    return { ...attempt, status, result: { status, diagnostics: { expected_notes: notes.length, matched_notes: matched, wrong_notes: attempt.wrong.length, missed_notes: notes.length - matched } } };
  }
  const allNotes = attempt.expectation.events.flatMap((event) => event.notes.map((note) => ({ ...note, spanId: event.spanId })));
  const parts = [...new Set(allNotes.map((note) => note.part))];
  const requested = attempt.grading.part_weights || attempt.requirement?.rubric?.part_weights || {};
  const raw = Object.fromEntries(parts.map((part) => [part, Number.isFinite(requested[part]) ? Math.max(0, requested[part]) : 1]));
  const total = Object.values(raw).reduce((sum, value) => sum + value, 0) || 1;
  const weights = Object.fromEntries(parts.map((part) => [part, raw[part] / total]));
  const wrongByPart = Object.fromEntries(parts.map((part) => [part, 0]));
  const aggregateWrongByPart = { ...wrongByPart };
  for (const wrong of attempt.wrong) {
    const attributed = attribution(attempt, wrong);
    if (attributed.part) {
      wrongByPart[attributed.part] += 1;
      aggregateWrongByPart[attributed.part] += 1;
    } else {
      for (const part of parts) aggregateWrongByPart[part] += weights[part];
    }
  }
  const partResults = Object.fromEntries(parts.map((part) => [part, resultSlice(attempt, allNotes.filter((note) => note.part === part), wrongByPart[part])]));
  const criteriaNames = attempt.matcher === 'timed' ? ['completeness', 'cleanliness', 'placement'] : ['completeness', 'cleanliness'];
  const criteria = Object.fromEntries(criteriaNames.map((name) => [name, parts.length ? parts.reduce((sum, part) => sum + partResults[part].criteria[name] * weights[part], 0) : 1]));
  criteria.cleanliness = parts.length ? parts.reduce((sum, part) => {
    const matched = partResults[part].diagnostics.matched_notes;
    const wrong = aggregateWrongByPart[part];
    return sum + (matched + wrong ? matched / (matched + wrong) : 0) * weights[part];
  }, 0) : 1;
  const spans = {};
  const spanIds = new Set(attempt.expectation.events.map((event) => event.spanId).filter((id) => id != null));
  for (const spanId of spanIds) {
    const spanNotes = allNotes.filter((note) => note.spanId === spanId);
    const spanPartNames = parts.filter((part) => spanNotes.some((note) => note.part === part));
    const spanWeightTotal = spanPartNames.reduce((sum, part) => sum + weights[part], 0) || 1;
    const spanWeights = Object.fromEntries(spanPartNames.map((part) => [part, weights[part] / spanWeightTotal]));
    const spanWrongs = attempt.wrong.filter((wrong) => wrong.spanId === spanId);
    const spanWrongByPart = Object.fromEntries(spanPartNames.map((part) => [part, 0]));
    const spanAggregateWrong = { ...spanWrongByPart };
    for (const wrong of spanWrongs) {
      const attributed = attribution(attempt, wrong);
      if (attributed.part && attributed.part in spanWrongByPart) {
        spanWrongByPart[attributed.part] += 1;
        spanAggregateWrong[attributed.part] += 1;
      } else {
        for (const part of spanPartNames) spanAggregateWrong[part] += spanWeights[part];
      }
    }
    const spanParts = Object.fromEntries(spanPartNames.map((part) => [
      part,
      resultSlice(attempt, spanNotes.filter((note) => note.part === part), spanWrongByPart[part]),
    ]));
    const emptySpan = resultSlice(attempt, [], spanWrongs.length);
    const spanCriteria = spanPartNames.length
      ? Object.fromEntries(criteriaNames.map((name) => [
        name,
        spanPartNames.reduce((sum, part) => sum + spanParts[part].criteria[name] * spanWeights[part], 0),
      ]))
      : emptySpan.criteria;
    if (spanPartNames.length) {
      spanCriteria.cleanliness = spanPartNames.reduce((sum, part) => {
        const matched = spanParts[part].diagnostics.matched_notes;
        const wrong = spanAggregateWrong[part];
        return sum + (matched + wrong ? matched / (matched + wrong) : 0) * spanWeights[part];
      }, 0);
    }
    spans[spanId] = {
      criteria: spanCriteria,
      parts: spanParts,
      diagnostics: resultSlice(attempt, spanNotes, spanWrongs.length).diagnostics,
    };
  }
  const rubricWeights = effectiveCriterionWeights(attempt, attempt.matcher);
  const usedWeight = criteriaNames.reduce((sum, name) => sum + Math.max(0, rubricWeights[name] || 0), 0) || 1;
  const score = criteriaNames.reduce((sum, name) => sum + criteria[name] * Math.max(0, rubricWeights[name] || 0), 0) / usedWeight;
  const thresholds = attempt.requirement?.rubric?.criteria || {};
  let failedCriteria = Object.entries(thresholds).filter(([name, value]) => !Number.isFinite(criteria[name]) || criteria[name] < value).map(([name]) => name);
  // Green means pass (owner, 2026-11-28): with `policy.inWindowPasses` (Learn, every step but Mastery),
  // a take whose every note was hit inside its window, none off-beat and no wrong key, passes its
  // timing even when the placement score is under the bar. The screen had shown every note green
  // and still said "Try again" for a child sitting a steady 0.15 s behind the click.
  if (attempt.policy?.inWindowPasses === true && attempt.matcher === 'timed' && failedCriteria.includes('placement')) {
    const claims = allNotes.map((note) => attempt.hits[note.id]);
    const allGreen = claims.every((hit) => hit && Number.isFinite(hit.driftMs) && !hit.offbeat) && attempt.wrong.length === 0;
    if (allGreen) failedCriteria = failedCriteria.filter((name) => name !== 'placement');
  }
  const targetBpm = Number(attempt.requirement?.gates?.pace?.target_bpm);
  const actualBpm = tempoAtQuarter(attempt.expectation.tempoMap, attempt.originQuarter);
  const pacePassed = Number.isFinite(targetBpm) ? Number.isFinite(actualBpm) && actualBpm >= targetBpm : null;
  const failedGates = pacePassed === false ? ['pace'] : [];
  const responseMedian = median(attempt.responses);
  const result = {
    status: 'completed', score, criteria, parts: partResults, spans,
    diagnostics: { expected_notes: allNotes.length, matched_notes: allNotes.filter((note) => attempt.hits[note.id]).length, wrong_notes: attempt.wrong.length, missed_notes: allNotes.filter((note) => !attempt.hits[note.id]).length, ...(Number.isFinite(responseMedian) ? { response_median_ms: responseMedian } : {}), ...(isFractionPolicy(attempt.policy) ? offbeatDiagnostics(attempt, allNotes) : {}) },
    ...(Number.isFinite(targetBpm) ? { gates: { pace: { passed: pacePassed, actual: actualBpm, target: targetBpm } } } : {}),
    rubric: { id: attempt.requirement?.rubric?.id || 'piano-assessment-v2', version: String(attempt.requirement?.rubric?.version || '2'), weights: rubricWeights, part_weights: weights },
    verdict: { score, passed: failedCriteria.length === 0 && failedGates.length === 0, failed_criteria: failedCriteria, failed_gates: failedGates },
  };
  return { ...attempt, status: 'completed', result };
}

export function assessmentProgress(attempt) {
  const expected = attempt.expectation.events.reduce((sum, event) => sum + event.notes.length, 0);
  const matched = Object.keys(attempt.hits).length;
  const timedIndex = attempt.matcher === 'timed'
    ? attempt.expectation.events.findIndex((event) => event.notes.some((note) => !attempt.hits[note.id] && !attempt.misses.includes(note.id)))
    : attempt.cursor;
  return { eventIndex: timedIndex < 0 ? attempt.expectation.events.length : timedIndex, expectedNotes: expected, matchedNotes: matched, ratio: expected ? matched / expected : 1, complete: attempt.status === 'completed' };
}

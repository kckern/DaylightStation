import { applyCoachEvent, createCoachPlan } from '../../../../../../../shared/music/learnCoach.mjs';
import { buildPianoAttemptEvidence } from '../../../performance/attemptEvidence.js';

const OUTBOX = 'piano.learn.coach.outbox.v1';
const LIMIT = 128;
const QUARANTINE_LIMIT = 20;
/**
 * A 4xx will fail the same way on every retry, except a timeout (408), a rate limit (429)
 * or missing sign-in (401). On the assessment write a 403 is the kiosk's write role, which
 * a grown-up can restore, so it is retried there too.
 */
const RETRIED = { coach: new Set([401, 408, 429]), attempt: new Set([401, 403, 408, 429]) };
export const isPermanentRefusal = (error, write = 'coach') => Number.isInteger(error?.status) && error.status >= 400 && error.status < 500 && !RETRIED[write].has(error.status);
const distinctRecent = (items) => [...new Map(items.map((item) => [JSON.stringify(item), item])).values()].slice(-QUARANTINE_LIMIT);
export const coachScopeKey = (scope) => JSON.stringify([scope.profileId, scope.scoreId, scope.fingerprint]);
const persistent = (scope) => Boolean(scope.profileId && scope.profileId !== 'guest');

/**
 * Reviews played today in the learner's other pieces, from the coach load (`reviewsToday: { dayKey, elsewhere }`), counted only
 * while the household day is still the one it was read for. The household's two reviews a day are one cap across pieces (Stage 5).
 */
export function reviewedElsewhereOn(reviewsToday, dayKey) {
  const count = reviewsToday?.elsewhere;
  return reviewsToday?.dayKey && reviewsToday.dayKey === dayKey && Number.isInteger(count) && count > 0 ? count : 0;
}

/** Store the plan recipe once per scope, not duplicate task projections. */
export function serializeCoachPlan(plan) {
  return { version: plan.version, scoreId: plan.scoreId, fingerprint: plan.fingerprint,
    authoredLadder: plan.authoredLadder, tempoMap: plan.tempoMap, criteria: plan.criteria, certification: plan.certification, goldLadder: plan.goldLadder, freshness: plan.freshness,
    // Joins are derived by createCoachPlan on the server too; posting them would rebuild joins of joins.
    segments: plan.segments.filter((segment) => segment.kind !== 'join').map((segment) => ({ id: segment.id, inMeasure: segment.inMeasure, outMeasure: segment.outMeasure,
      printedMeasures: segment.printedMeasures, playableParts: segment.playableParts, label: segment.label,
      name: segment.name, authoredLadder: segment.authoredLadder,
      ...((plan.authoredLadder || segment.authoredLadder) ? { ladder: segment.ladder } : {}) })),
  };
}

/** Ordered assessment -> coaching writes with durable, profile-scoped retry. */
export function createLearnCoachClient({ request, storage = null, onChange = () => {}, now = () => new Date(), dayKey, logger } = {}) {
  if (typeof request !== 'function') throw new Error('Coaching needs a request transport');
  const entries = new Map();let disposed = false;let storageError = null;
  const context = () => { const at = now();const iso = typeof at === 'string' ? at : at.toISOString();return { now: iso, dayKey: dayKey?.() ?? iso.slice(0, 10) }; };
  const read = () => {
    try {
      const parsed = JSON.parse(storage?.getItem(OUTBOX) ?? '{}');
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Saved progress queue has an unreadable format');
      return parsed;
    }
    catch (error) { storageError = error.message;return {}; }
  };
  const restoreItems = (scope, held) => {
    const items = []; const quarantined = Array.isArray(held?.quarantined) ? [...held.quarantined] : [];
    const source = held?.items ?? [];
    if (!Array.isArray(source)) quarantined.push(source);
    else for (const item of source) {
      try {
        const event = item?.body?.event;
        const recipe = item?.body?.plan;
        if (!event?.id || !['selection', 'outcome', 'set-aside', 'skip-rhythm', 'review-skip'].includes(event.type) || event.profileId !== scope.profileId
          || recipe?.scoreId !== scope.scoreId || recipe.fingerprint !== scope.fingerprint
          || (event.type === 'outcome' && (!item.evidence || item.evidence.attempt_id !== event.id))) throw new Error('Unreadable queued take');
        applyCoachEvent(null, event, { plan: createCoachPlan(recipe), ...context() });
        items.push(item);
      } catch { quarantined.push(item); }
    }
    return { items, quarantined: distinctRecent(quarantined) };
  };
  const ensure = (scope, plan) => {
    const key = coachScopeKey(scope);
    if (!entries.has(key)) {
      const held = persistent(scope) ? read()[key] : null;
      let restoredPlan = plan;
      if (!restoredPlan && held?.plan) { try { restoredPlan = createCoachPlan(held.plan); } catch (error) { storageError = error.message; } }
      entries.set(key, { scope: { ...scope }, plan: restoredPlan ?? null,
        ...restoreItems(scope, held), acknowledged: new Set(), serverState: null, legacy: {}, reviewsToday: null, loaded: !persistent(scope), error: null, running: null });
    }
    const entry = entries.get(key);if (plan) entry.plan = plan;return entry;
  };
  const snapshot = (entry) => {
    const state = entry.plan ? entry.items.reduce((current, item) => applyCoachEvent(current, item.body.event, { plan: createCoachPlan(item.body.plan), legacy: entry.legacy, ...context() }), entry.serverState) : entry.serverState;
    return { scope: entry.scope, state, legacy: entry.legacy, reviewsToday: entry.reviewsToday, loaded: entry.loaded,
      revision: entry.serverState?.revision ?? 0, pendingCount: entry.items.length, storageError,
      error: entry.error, recoveryError: entry.quarantined.length ? 'Some earlier practice could not be restored. It is retained on this device; export it for recovery. You can continue practicing.' : null, saveStatus: !persistent(entry.scope) ? 'guest' : entry.error ? 'error' : entry.items.length ? 'pending' : entry.loaded ? 'saved' : 'loading' };
  };
  const emit = (entry) => { if (!disposed) onChange(entry.scope, snapshot(entry)); };
  const persist = (entry) => {
    if (!persistent(entry.scope)) return;
    try {
      if (!storage) throw new Error('Browser storage is unavailable');
      const data = read();const key = coachScopeKey(entry.scope);
      const restored = restoreItems(entry.scope, data[key]);
      entry.quarantined = distinctRecent([...restored.quarantined, ...entry.quarantined]);
      const merged = new Map(restored.items.map((item) => [item.body.event.id, item]));
      for (const item of entry.items) merged.set(item.body.event.id, item);
      for (const id of entry.acknowledged) merged.delete(id);
      entry.items = [...merged.values()];
      if (entry.items.length || entry.quarantined.length) data[key] = { scope: entry.scope, plan: serializeCoachPlan(entry.plan), items: entry.items, quarantined: entry.quarantined };
      else delete data[key];
      storage.setItem(OUTBOX, JSON.stringify(data));
    } catch (error) { storageError = error.message; }
  };
  const url = (scope) => `api/v1/piano/users/${encodeURIComponent(scope.profileId)}/practice/${encodeURIComponent(scope.scoreKey)}/coach`;
  const accept = (entry, response) => {
    if ((response?.revision ?? 0) >= (entry.serverState?.revision ?? 0)) {
      entry.serverState = response?.state ?? null;
      entry.legacy = response?.legacy ?? entry.legacy;
    }
    // Only a load answers it; a saved take's answer leaves it as it was.
    if (response && 'reviewsToday' in response) entry.reviewsToday = response.reviewsToday ?? null;
    entry.loaded = true;
  };
  const drain = (entry) => {
    if (entry.running) return entry.running;
    if (disposed || !persistent(entry.scope) || !entry.items.length) return Promise.resolve(snapshot(entry));
    entry.running = (async () => {
      entry.error = null;emit(entry);
      try {
        while (entry.items.length && !disposed) {
          const item = entry.items[0];
          let response;let write = 'attempt';
          try {
            if (item.evidence && !item.assessmentSaved) {
              await request(`api/v1/piano/users/${encodeURIComponent(entry.scope.profileId)}/attempts`, { method: 'POST', body: item.evidence });
              item.assessmentSaved = true;persist(entry);
              if (disposed) break;
            }
            write = 'coach';
            response = await request(url(entry.scope), { method: 'POST', body: item.body });
          } catch (error) {
            if (!isPermanentRefusal(error, write)) throw error;
            // Retrying would fail the same way and hold every later take behind it.
            const { event } = item.body;
            entry.quarantined = distinctRecent([...entry.quarantined, item]);
            entry.acknowledged.add(event.id);
            entry.items = entry.items.filter((pending) => pending.body.event.id !== event.id);
            persist(entry);
            logger?.warn?.('piano.learn.coach.quarantined', { learnerId: entry.scope.profileId, scoreId: entry.scope.scoreId, eventId: event.id,
              write, status: error.status, type: event.type, passageId: event.task?.passageId ?? null, skill: event.task?.skill ?? null, error: error.message });
            emit(entry);
            continue;
          }
          accept(entry, response);
          entry.acknowledged.add(item.body.event.id);
          entry.items = entry.items.filter((pending) => pending.body.event.id !== item.body.event.id);
          persist(entry);
          logger?.info?.('piano.learn.save-ack', { learnerId: entry.scope.profileId, eventId: item.body.event.id, revision: response.revision });
          emit(entry);
        }
      } catch (error) {
        entry.error = error.message;
        logger?.warn?.('piano.learn.save-failed', { learnerId: entry.scope.profileId, scoreId: entry.scope.scoreId, error: error.message });
      } finally { entry.running = null;emit(entry); }
      return snapshot(entry);
    })();
    return entry.running;
  };
  return {
    get: (scope) => snapshot(ensure(scope)),
    async load(scope, plan) {
      // React may replay effect setup after cleanup using the same client.
      disposed = false;
      const entry = ensure(scope, plan);
      if (!persistent(scope)) { emit(entry);return snapshot(entry); }
      try {
        const query = new URLSearchParams({ scoreId: scope.scoreId, fingerprint: scope.fingerprint });
        accept(entry, await request(`${url(scope)}?${query}`, { method: 'GET' }));entry.error = null;
      } catch (error) { entry.loaded = true;entry.error = error.message; }
      emit(entry);await drain(entry);return snapshot(entry);
    },
    async enqueue(scope, event, plan) {
      const entry = ensure(scope, plan);
      const captured = structuredClone({ ...event, profileId: scope.profileId });
      if (!persistent(scope)) {
        entry.serverState = applyCoachEvent(entry.serverState, captured, { plan, ...context() });entry.loaded = true;emit(entry);return snapshot(entry);
      }
      if (!entry.items.some((item) => item.body.event.id === captured.id)) {
        const storedCount = Object.entries(read()).filter(([key]) => key !== coachScopeKey(scope)).reduce((n, [, value]) => n + (Array.isArray(value?.items) ? value.items.length : 0), 0);
        if (storedCount + entry.items.length >= LIMIT) { entry.error = 'Progress queue is full';emit(entry);throw new Error(entry.error); }
        const item = { body: { event: captured, plan: serializeCoachPlan(plan) }, assessmentSaved: false };
        if (captured.type === 'outcome') {
          const { assessmentId: ignoredId, ...result } = captured.result;void ignoredId;
          item.evidence = buildPianoAttemptEvidence({ result, attemptId: captured.id,
            activityId: `learn:${scope.scoreId}:${captured.task.skill}`, kind: 'score', purpose: 'practice',
            prompt: { exercise_id: scope.scoreId, mode: captured.task.mode, label: captured.task.label },
            context: { surface: 'sheet-music-learn', matcher: captured.task.mode === 'cued' ? 'timed' : 'cursor',
              mode: captured.task.mode, inputContractVersion: 'onsets-v1', learnCoachTask: captured.task,
              program_id: `learn:${captured.task.passageId}:${captured.task.skill}` }, providerVersion: 'exercise-runtime-v5-onsets' });
        }
        entry.items.push(item);persist(entry);
      }
      entry.error = null;emit(entry);return drain(entry);
    },
    async retry(scope) {
      const entry = ensure(scope);entry.error = null;
      if (!entry.items.length) return this.load(scope, entry.plan);
      return drain(entry);
    },
    recoveryData(scope) { return JSON.stringify({ scope, unreadable: ensure(scope).quarantined }, null, 2); },
    dispose() { disposed = true; },
  };
}

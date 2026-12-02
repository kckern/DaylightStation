import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { projectCoach } from '../../../../../../../shared/music/learnCoach.mjs';
import { DaylightAPI } from '../../../../../../../frontend/src/lib/api.mjs';
import getLogger from '../../../../../../../frontend/src/lib/logging/Logger.js';
import { usePianoUser } from '../../PianoUserContext.jsx';
import { usePianoKioskConfigOptional } from '../../PianoConfig.jsx';
import { practiceKeyOf } from './practiceKey.js';
import { coachScopeKey, createLearnCoachClient, reviewedElsewhereOn } from './learnCoachClient.js';

const request = (path, { method = 'GET', body } = {}) => DaylightAPI(path, body ?? {}, method);
const freshId = () => `coach-${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
const safeStorage = () => { try { return globalThis.localStorage ?? null; } catch { return null; } };
/** The household day (`YYYY-MM-DD`) in `timezone` now, or '' when the timezone is unknown. */
const householdDay = (timezone) => (timezone
  ? new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()) : '');
/** Milliseconds until the next household midnight (a second past it), never under a second. */
function untilMidnight(timezone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: timezone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(new Date()).map((part) => [part.type, part.value]));
  const elapsed = ((Number(parts.hour) * 60 + Number(parts.minute)) * 60 + Number(parts.second)) * 1000 + (Date.now() % 1000);
  return Math.max(1000, 86400000 - elapsed + 1000);
}

export default function useLearnCoach({ plan, legacy = {} }) {
  const { currentUser } = usePianoUser();
  const config = usePianoKioskConfigOptional()?.config;
  const timezone = config?.timezone;
  const scope = useMemo(() => ({ profileId: currentUser ?? 'guest', scoreId: plan.scoreId,
    scoreKey: practiceKeyOf(plan.scoreId), fingerprint: plan.fingerprint }), [currentUser, plan.scoreId, plan.fingerprint]);
  const key = coachScopeKey(scope);const scopeRef = useRef(key);scopeRef.current = key;
  const [snapshot, setSnapshot] = useState(null);
  const logger = useMemo(() => getLogger().child({ component: 'piano-learn-coach' }), []);
  const timezoneRef = useRef(timezone);timezoneRef.current = timezone;
  const dayKey = useCallback(() => householdDay(timezoneRef.current), []);
  // The day the projection is made for. Gold the day after piece Silver and the day's warm-up (R4) turn on it, so it moves at
  // household midnight and when the page comes back into view, without waiting for a take.
  const [today, setToday] = useState(() => householdDay(timezone));
  useEffect(() => {
    const refresh = () => setToday(householdDay(timezone));
    refresh();
    let timer = null;
    const arm = () => { if (timezone) timer = setTimeout(() => { refresh(); arm(); }, untilMidnight(timezone)); };
    arm();
    const visible = () => { if (globalThis.document?.visibilityState !== 'hidden') refresh(); };
    globalThis.document?.addEventListener?.('visibilitychange', visible);
    return () => { clearTimeout(timer); globalThis.document?.removeEventListener?.('visibilitychange', visible); };
  }, [timezone]);
  const [client] = useState(() => createLearnCoachClient({ request, storage: safeStorage(), logger, dayKey,
    onChange: (changedScope, value) => { if (coachScopeKey(changedScope) === scopeRef.current) setSnapshot({ ...value, key: coachScopeKey(changedScope) }); } }));
  useEffect(() => { client.load(scope, plan); }, [client, key, plan, scope]);
  // Back into view, the load is asked again: reviews played meanwhile in other pieces (`reviewsToday`) count against today's cap,
  // and the saved state may have moved on another screen.
  useEffect(() => {
    const visible = () => { if (globalThis.document?.visibilityState !== 'hidden') client.load(scope, plan); };
    globalThis.document?.addEventListener?.('visibilitychange', visible);
    return () => globalThis.document?.removeEventListener?.('visibilitychange', visible);
  }, [client, plan, scope]);
  useEffect(() => {
    const reconnect = () => { client.retry(scope).catch(() => {}); };
    globalThis.addEventListener?.('online', reconnect);
    return () => globalThis.removeEventListener?.('online', reconnect);
  }, [client, scope]);
  useEffect(() => () => client.dispose(), [client]);
  const active = snapshot?.key === key ? snapshot : { state: null, legacy: {}, loaded: currentUser === 'guest', saveStatus: currentUser === 'guest' ? 'guest' : 'loading' };
  const mergedLegacy = useMemo(() => ({ ...legacy, ...active.legacy }), [legacy, active.legacy]);
  // The household's two reviews a day are one cap across pieces: the load says how many were played today in the others.
  const reviewedElsewhere = reviewedElsewhereOn(active.reviewsToday, today);
  const projection = useMemo(() => projectCoach({ plan, state: active.state, legacy: mergedLegacy, dayKey: today, reviewedElsewhere }),
    [plan, active.state, mergedLegacy, today, reviewedElsewhere]);
  // FRESHNESS: one line per piece open with every certified unit's schedule, once the learner's state has loaded, so the
  // spread of due days (and lapses) can be read per piece in the log store. The per-passage line is LearnCoach's.
  const freshnessLogged = useRef(null);
  useEffect(() => {
    if (!active.loaded || freshnessLogged.current === key) return;
    const units = Object.fromEntries(Object.entries(projection.freshness ?? {}).filter(([, value]) => value)
      .map(([id, value]) => [id, { dueDay: value.dueDay, level: value.level, lapses: value.lapses ?? 0 }]));
    freshnessLogged.current = key;
    if (Object.keys(units).length) logger.sampled('piano.learn.freshness.piece', { scoreId: plan.scoreId, units }, { maxPerMinute: 20 });
  }, [active.loaded, key, projection.freshness, plan.scoreId, logger]);
  const send = useCallback((event) => client.enqueue(scope, event, plan).catch((error) => {
    logger.warn('piano.learn.queue-failed', { learnerId: scope.profileId, error: error.message });
    return { saveStatus: 'error' };
  }), [client, scope, plan, logger]);
  const record = useCallback((task, result) => send({ id: result.assessmentId ?? freshId(), type: 'outcome', task,
    result: { ...result, inputContractVersion: 'onsets-v1' } }), [send]);
  const selectTask = useCallback((task) => send({ id: freshId(), type: 'selection', task }), [send]);
  const setAside = useCallback((task) => send({ id: freshId(), type: 'set-aside', task }), [send]);
  // The rhythm step passed over for this unit: it earns nothing and is not offered here again.
  const skipRhythm = useCallback((task) => send({ id: freshId(), type: 'skip-rhythm', task }), [send]);
  // A due review skipped for today (after one try): it leaves the review queue until tomorrow and earns nothing.
  const skipReview = useCallback((task) => send({ id: freshId(), type: 'review-skip', task }), [send]);
  const retry = useCallback(() => client.retry(scope), [client, scope]);
  const recoveryData = useCallback(() => client.recoveryData(scope), [client, scope]);
  return { ...active, state: active.state ?? projection.state, projection, dayKey: today || null, record, selectTask, setAside, skipRhythm, skipReview, retry, recoveryData, profileId: scope.profileId };
}

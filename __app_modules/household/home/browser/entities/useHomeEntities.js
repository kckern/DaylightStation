import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useVisibleRefresh } from '@/lib/hooks/useVisibleRefresh.js';
import { invalidateApiResources, useApiResource } from '@/lib/hooks/useApiResource.js';
import { DaylightAPI } from '@/lib/api.mjs';
import { createSettle } from '@shared-contracts/intent/settle.mjs';
import { createSerializer } from '@shared-contracts/intent/serialize.mjs';
import { deviceWords } from '@shared-contracts/intent/deviceWords.mjs';
import homeLogger from '../homeLogger.js';

const PATH = 'api/v1/home-dashboard/entities';
const REFRESH_MS = 10_000;
const READ_TIMEOUT_MS = 25_000;
// How long a toggle's expected state is shown without the platform agreeing, before the
// switch falls back to the actual with words. Zigbee/MQTT state lags the service call.
const PENDING_MS = 15_000;
// While a toggle is pending, how often a fresh reading is asked for.
const SETTLE_POLL_MS = 1_000;

const logger = homeLogger.child({ component: 'home-entities' });

export function canTurnOff(entity) {
  return entity.stateClass === 'on' && entity.controllable && !entity.pending;
}

/**
 * Live home entities: polled while the tab is visible, with optimistic toggles
 * that show the new state until the next reading confirms (or contradicts) it.
 */
export function useHomeEntities({ active = true, refreshMs = REFRESH_MS } = {}) {
  const { data, loading, error, reload, revalidating, poll } = useApiResource(active ? PATH : null, {
    label: 'home entities', logger, swr: true, timeoutMs: READ_TIMEOUT_MS,
  });
  // One settle per entity (the shared rule): the switch shows the intent until a fresh reading
  // agrees; past the window it shows the actual with plain words for a few seconds.
  const settles = useRef(new Map());
  const [tick, setTick] = useState(0);
  const bump = useCallback(() => setTick(n => n + 1), []);
  // One serializer per entity (newest-wins sends, `serialize.mjs`): one command in flight; a
  // tap during it replaces any tap still waiting, and one that waited over 5 s is dropped.
  const serializers = useRef(new Map());
  const [roomCommands, setRoomCommands] = useState({});

  useVisibleRefresh({ active, intervalMs: refreshMs, reload, poll });

  const settleFor = (id) => {
    if (!settles.current.has(id)) settles.current.set(id, createSettle({ timeoutMs: PENDING_MS }));
    return settles.current.get(id);
  };
  const serializerFor = (id) => {
    if (!serializers.current.has(id)) serializers.current.set(id, createSerializer({ logger }));
    return serializers.current.get(id);
  };

  // A reading stamped with the entity's own last_changed. A reading that already equals the
  // target closes at once (HA never moves last_changed for an entity already there).
  useEffect(() => {
    if (!data?.entities) return;
    const byId = new Map(data.entities.map((e) => [e.id, e]));
    for (const [id, settle] of settles.current) {
      const reading = byId.get(id);
      if (!reading) continue;
      settle.reading({ value: reading.stateClass, startedAt: Date.parse(reading.lastChanged) });
    }
    bump();
  }, [data, bump]);

  // While an intent is open: re-evaluate the window every second and ask for a fresh reading
  // (the resource skips a poll while a read is in flight, so requests never overlap). Without
  // this the only readings are the 10 s poll's, and the window could end with none taken.
  const live = [...settles.current.values()].some((s) => s.view().phase !== 'idle');
  const pollRef = useRef(poll);
  pollRef.current = poll;
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => {
      bump();
      if ([...settles.current.values()].some((s) => s.view().phase === 'pending')) pollRef.current?.();
    }, SETTLE_POLL_MS);
    return () => clearInterval(timer);
  }, [live, bump]);

  useEffect(() => {
    if (!data) return;
    logger.debug('home.entities.loaded', {
      count: data.entities?.length ?? 0, rooms: data.rooms?.length ?? 0, summary: Boolean(data.summary),
    });
  }, [data]);

  const toggle = useCallback(async (entity) => {
    const id = entity.id;
    // The target comes from what the switch shows (the intent while one is open).
    const target = entity.stateClass === 'on' ? 'off' : 'on';
    const settle = settleFor(id);
    const open = settle.view();
    if (open.phase === 'pending' && open.target === target) return true; // same target: no re-send
    const token = settle.open(target, {
      matches: (t, actual) => actual === t,
      words: (t, _actual, reason) => deviceWords(entity.name, t, reason),
      staleMayClose: true,
    });
    bump();
    logger.info('home.entities.toggle', { entityId: id, from: entity.stateClass, to: target });
    // An explicit target, not 'toggle': a change someone else made between render and tap must
    // not be inverted. The command time stamps the accept: HA may change the entity before the
    // response comes back.
    let sentAt;
    const result = await serializerFor(id).send(() => {
      sentAt = Date.now();
      return DaylightAPI('api/v1/home-dashboard/toggle', { entityId: id, desiredState: target }, 'POST');
    }, { entityId: id, target });
    try {
      if (result.outcome === 'sent') { settle.accepted(token, sentAt); return true; }
      if (result.outcome === 'superseded') return true; // the newer tap's intent carries on
      const reason = result.outcome === 'dropped' ? result.words : result.error?.message;
      logger.warn('home.entities.toggle.failed', { entityId: id, outcome: result.outcome, error: reason });
      settle.rejected(token, reason);
      return false;
    } finally {
      bump();
      invalidateApiResources(path => path === PATH);
    }
  }, [bump]);

  /** Turn off every entity given (a room's lit lamps); one request each, together. */
  const turnOff = useCallback(async (roomId, list) => {
    const lit = list.filter(entity => canTurnOff(entity) && !serializers.current.get(entity.id)?.busy());
    if (!lit.length) return;
    setRoomCommands(current => ({ ...current, [roomId]: { pending: true, ids: lit.map(entity => entity.id) } }));
    logger.info('home.entities.turn-off-many', { count: lit.length, entityIds: lit.map((e) => e.id) });
    const results = await Promise.all(lit.map((e) => toggle(e)));
    const failedIds = lit.filter((entity, i) => !results[i]).map(entity => entity.id);
    setRoomCommands(current => {
      const next = { ...current };
      const remaining = current[roomId].ids.filter(id => failedIds.includes(id));
      if (remaining.length) next[roomId] = { pending: false, ids: remaining };
      else delete next[roomId];
      return next;
    });
    return !failedIds.length;
  }, [toggle]);

  // An off reading retires a target even if its transport acknowledgement is still pending.
  useEffect(() => {
    if (!data?.entities) return;
    setRoomCommands(current => {
      let next = current;
      for (const [roomId, command] of Object.entries(current)) {
        const remaining = command.ids.filter(id => data.entities.some(entity => entity.id === id && canTurnOff(entity)));
        if (remaining.length === command.ids.length) continue;
        if (next === current) next = { ...current };
        if (command.pending || remaining.length) next[roomId] = { ...command, ids: remaining };
        else delete next[roomId];
      }
      return next;
    });
  }, [data]);

  // The 1 s tick (and each reading or tap) re-reads the settles.
  const entities = useMemo(() => (data?.entities || []).map((e) => {
    const settle = settles.current.get(e.id);
    const view = settle?.view();
    if (view?.phase === 'pending') return { ...e, stateClass: view.target, state: view.target, pending: true };
    if (view?.phase === 'contradicted') return { ...e, intentWords: view.words };
    return e;
  }), [data, tick]);

  return {
    entities,
    rooms: data?.rooms || [],
    types: data?.types || [],
    stateClasses: data?.stateClasses || [],
    haUrl: data?.haUrl || null,
    // The mosaic's groups (byRoom / byType); absent on an older server.
    mosaic: data?.mosaic || null,
    // Absent on an older server; the views degrade without it.
    summary: data?.summary || null,
    hasData: Boolean(data),
    loading, error, revalidating, reload, toggle, turnOff, roomCommands,
  };
}

export default useHomeEntities;

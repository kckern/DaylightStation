// frontend/src/screen-framework/publishers/registrySessionSource.js
//
// createRegistrySessionSource — a SessionSource ({getSnapshot, subscribe})
// whose backing player/queueController is whatever is currently registered in
// the playerSessionRegistry. When nothing is registered it behaves exactly
// like the idle fallback source (`createSessionSource({ ownerId })`).
//
// This is what ScreenRenderer feeds into <SessionSourceProvider> so the
// renderer-level <SessionStatePublisher> can observe a Player mounted far
// away (overlay or nav stack). Everything is wrapped defensively: a broken
// registration degrades to the idle snapshot, never a crash.
import { createSessionSource } from './SessionSource.js';
import { getDeviceAudienceStore } from './deviceAudience.js';
import { getDeviceFilterStore } from './deviceFilterState.js';
import getLogger from '../../../../frontend/src/lib/logging/Logger.js';

let _logger;
function logger() {
  if (!_logger) _logger = getLogger().child({ component: 'registrySessionSource' });
  return _logger;
}

function randomSessionId() {
  try {
    if (typeof globalThis !== 'undefined'
      && globalThis.crypto
      && typeof globalThis.crypto.randomUUID === 'function') {
      return globalThis.crypto.randomUUID();
    }
  } catch {
    // fall through
  }
  return `sess-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * @param {object} opts
 * @param {object} opts.registry  — playerSessionRegistry instance.
 * @param {string} opts.ownerId   — deviceId; goes in snapshot.meta.ownerId.
 * @param {string} [opts.sessionId] — stable session id (generated if omitted).
 * @param {object} [opts.controls] — screen session controls (session/screenSessionControls.js).
 *   When given, every snapshot carries `controls` (tech doc §9.14) and the
 *   latest command origin as `meta.origin`, and control changes re-publish.
 * @param {object} [opts.audience] — who-is-using-it store (deviceAudience.js); defaults
 *   to the window's shared store. Every snapshot carries the latest declaration as
 *   `audience` (idle ones too), and a declaration change re-publishes.
 */
export function createRegistrySessionSource({ registry, ownerId, sessionId, controls = null, audience = getDeviceAudienceStore(), filter = getDeviceFilterStore() } = {}) {
  if (!registry || typeof registry.getCurrent !== 'function') {
    throw new TypeError('createRegistrySessionSource: registry is required');
  }
  if (!ownerId || typeof ownerId !== 'string') {
    throw new TypeError('createRegistrySessionSource: ownerId (non-empty string) is required');
  }

  // One stable sessionId across registration changes so fleet consumers see a
  // continuous session per screen, not a new id every time a player mounts.
  const sid = sessionId && typeof sessionId === 'string' ? sessionId : randomSessionId();

  const idleSource = createSessionSource({ ownerId, sessionId: sid });

  // Cache the adapted source per registration identity so getSnapshot()
  // doesn't rebuild it on every call.
  let cachedReg = null;
  let cachedSource = null;

  const sourceFor = (reg) => {
    if (!reg) return idleSource;
    if (cachedReg === reg && cachedSource) return cachedSource;
    const queueController = reg.queueController
      ?? (reg.item ? { getCurrentItem: () => reg.item } : null);
    cachedReg = reg;
    cachedSource = createSessionSource({
      player: reg.player ?? null,
      queueController,
      ownerId,
      sessionId: sid,
    });
    return cachedSource;
  };

  const currentSource = () => {
    try {
      return sourceFor(registry.getCurrent());
    } catch (err) {
      logger().warn('source-resolve-failed', { error: String(err?.message ?? err) });
      return idleSource;
    }
  };

  const decorate = (snapshot) => {
    if (!snapshot) return snapshot;
    let out = snapshot;
    if (controls) {
      try {
        const origin = controls.getOrigin?.();
        out = { ...out, controls: controls.toPublished(), meta: { ...out.meta, ...(origin ? { origin } : {}) } };
      } catch (err) {
        logger().warn('controls-decorate-failed', { error: String(err?.message ?? err) });
      }
    }
    // Who is using the device (snapshot.audience) — declared by the surface.
    try {
      const who = audience?.get?.();
      if (who) out = { ...out, audience: who };
    } catch (err) {
      logger().warn('audience-decorate-failed', { error: String(err?.message ?? err) });
    }
    // Whether the screen is filtering the film it plays (snapshot.filter).
    try {
      const f = filter?.get?.();
      if (f) out = { ...out, filter: f };
    } catch (err) {
      logger().warn('filter-decorate-failed', { error: String(err?.message ?? err) });
    }
    return out;
  };

  function getSnapshot() {
    return decorate(getBareSnapshot());
  }

  function getBareSnapshot() {
    try {
      return currentSource().getSnapshot();
    } catch (err) {
      logger().warn('snapshot-failed', { error: String(err?.message ?? err) });
      try {
        return idleSource.getSnapshot();
      } catch {
        return null; // useSessionStatePublisher skips null snapshots
      }
    }
  }

  const invokeCurrent = (method, fallback, ...args) => {
    try {
      const source = currentSource();
      return typeof source?.[method] === 'function' ? source[method](...args) : fallback;
    } catch (err) {
      logger().warn('owner-port-failed', { method, error: String(err?.message ?? err) });
      return fallback;
    }
  };

  const fallbackCapture = () => ({
    snapshot: getSnapshot(),
    identity: null,
    capabilities: { handoffV1: false, seekable: false, liveEdge: false },
  });

  function subscribeNative(listener) {
    if (typeof listener !== 'function') return () => {};
    let innerUnsub = null;
    const wireInner = () => {
      try { innerUnsub?.(); } catch { /* ignore */ }
      innerUnsub = null;
      try { innerUnsub = currentSource().subscribeNative?.(listener) ?? null; } catch (err) {
        logger().warn('native-subscribe-failed', { error: String(err?.message ?? err) });
      }
    };
    wireInner();
    let registryUnsub = () => {};
    try { registryUnsub = registry.subscribe(wireInner); } catch (err) {
      logger().warn('registry-native-subscribe-failed', { error: String(err?.message ?? err) });
    }
    return () => {
      try { registryUnsub(); } catch { /* ignore */ }
      try { innerUnsub?.(); } catch { /* ignore */ }
    };
  }

  function subscribe({ onChange, onStateTransition } = {}) {
    let innerUnsub = null;

    const wireInner = () => {
      if (typeof innerUnsub === 'function') {
        try { innerUnsub(); } catch { /* ignore */ }
      }
      innerUnsub = null;
      try {
        innerUnsub = currentSource().subscribe({ onChange, onStateTransition });
      } catch (err) {
        logger().warn('inner-subscribe-failed', { error: String(err?.message ?? err) });
      }
    };

    wireInner();

    let registryUnsub = () => {};
    try {
      registryUnsub = registry.subscribe(() => {
        wireInner();
        // Registration flips are both a content change and (usually) a state
        // transition — emit both so the publisher re-publishes immediately and
        // starts/stops its heartbeat.
        try { onChange?.(); } catch (err) {
          logger().warn('onChange-threw', { error: String(err?.message ?? err) });
        }
        try {
          const state = getSnapshot()?.state ?? 'idle';
          onStateTransition?.(state);
        } catch (err) {
          logger().warn('onStateTransition-threw', { error: String(err?.message ?? err) });
        }
      });
    } catch (err) {
      logger().warn('registry-subscribe-failed', { error: String(err?.message ?? err) });
    }

    let controlsUnsub = () => {};
    if (controls?.subscribe && typeof onChange === 'function') {
      controlsUnsub = controls.subscribe(() => {
        try { onChange(); } catch (err) {
          logger().warn('onChange-threw', { error: String(err?.message ?? err) });
        }
      });
    }

    let audienceUnsub = () => {};
    if (audience?.subscribe && typeof onChange === 'function') {
      audienceUnsub = audience.subscribe(() => {
        try { onChange(); } catch (err) { logger().warn('onChange-threw', { error: String(err?.message ?? err) }); }
      });
    }

    let filterUnsub = () => {};
    if (filter?.subscribe && typeof onChange === 'function') {
      filterUnsub = filter.subscribe(() => {
        try { onChange(); } catch (err) { logger().warn('onChange-threw', { error: String(err?.message ?? err) }); }
      });
    }

    return () => {
      try { filterUnsub(); } catch { /* ignore */ }
      try { registryUnsub(); } catch { /* ignore */ }
      try { controlsUnsub(); } catch { /* ignore */ }
      try { audienceUnsub(); } catch { /* ignore */ }
      if (typeof innerUnsub === 'function') {
        try { innerUnsub(); } catch { /* ignore */ }
      }
    };
  }

  return {
    getSnapshot,
    // Undecorated snapshot — what the playback owner holds, without the
    // published controls block (used by the controls' own ports).
    getBareSnapshot,
    get controls() { return controls; },
    getActionOwner: () => invokeCurrent('getActionOwner', null),
    applyQueue: (snapshot) => invokeCurrent('applyQueue', { ok: false, code: 'ITEM_ACTION_UNSUPPORTED' }, snapshot),
    capture: () => {
      try {
        const source = currentSource();
        return typeof source?.capture === 'function' ? source.capture() : fallbackCapture();
      } catch (err) {
        logger().warn('owner-port-failed', { method: 'capture', error: String(err?.message ?? err) });
        return fallbackCapture();
      }
    },
    adopt: (snapshot, options) => invokeCurrent('adopt', { ok: false, code: 'UNSUPPORTED' }, snapshot, options),
    adoptAndBeginHandoffStart: (request) => invokeCurrent('adoptAndBeginHandoffStart', { ok: false, code: 'UNSUPPORTED' }, request),
    getHandoffBoundaryBinding: (operationId) => invokeCurrent('getHandoffBoundaryBinding', null, operationId),
    subscribeHandoffBoundaryBinding: (listener) => {
      if (typeof listener !== 'function') return () => {};
      let innerUnsub = null;
      const wire = () => {
        try { innerUnsub?.(); } catch { /* ignore */ }
        innerUnsub = invokeCurrent('subscribeHandoffBoundaryBinding', () => {}, listener);
      };
      wire();
      const registryUnsub = registry.subscribe(wire);
      return () => { try { registryUnsub?.(); } catch { /* ignore */ } try { innerUnsub?.(); } catch { /* ignore */ } };
    },
    getNativeObservation: () => invokeCurrent('getNativeObservation', null),
    subscribeNative,
    stopIfCurrent: (expected) => invokeCurrent('stopIfCurrent', { ok: false, code: 'SOURCE_CHANGED' }, expected),
    subscribe,
    get sessionId() { return sid; },
    get ownerId() { return ownerId; },
  };
}

export default createRegistrySessionSource;

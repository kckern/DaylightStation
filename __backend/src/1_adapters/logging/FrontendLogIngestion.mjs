/**
 * Log Ingestion Service
 *
 * Processes incoming log events from frontend clients via WebSocket or HTTP.
 */

import { getDispatcher, isLoggingInitialized } from '#system/logging/dispatcher.mjs';
import { formatLocalTimestamp } from '#system/logging/localTimestamp.mjs';
import { getSessionFileTransport } from '#system/logging/transports/sessionFile.mjs';
import { getSessionEventsFileTransport } from '#system/logging/transports/sessionEventsFile.mjs';
import { createIngestRateLimiter } from './ingestRateLimiter.mjs';
import { createEventIdFilter } from './eventIdFilter.mjs';

/**
 * Predicate: is this a full-fidelity input-telemetry event?
 * Input-channel events bypass the semantic dispatcher and session-file entirely,
 * routing straight to the .events stream transport.
 */
export function isInputChannel(event) { return event?.context?.channel === 'input'; }



/**
 * Process incoming log events from frontend
 * @param {Object} payload - WebSocket or HTTP message payload
 * @param {Object} clientMeta - Client metadata { ip?, userAgent? }
 * @param {Object} [hooks]
 * @param {(normalized: Object) => void} [hooks.onEvent] - called once per
 *   normalized event (the same `{event, data, context, ...}` shape the
 *   dispatcher receives), for EVERY event including input-channel telemetry —
 *   BEFORE dispatch/session-file writes. Additive, optional, never throws the
 *   caller: a throwing hook is caught and logged, never lets a presence
 *   observer (e.g. `FitnessPresenceTracker.observe`, composed in
 *   `5_composition/modules/donow.mjs`) take down log ingestion. There is no
 *   per-event-name hook registry here — `ingestFrontendLogs` has exactly one
 *   call site (`app.mjs`'s WS message handler), so a single caller-supplied
 *   hook is enough; a second consumer can fan out from there.
 * @returns {number} Number of events processed
 */
/**
 * Process-wide limiter. Frontend logging is only as well-behaved as the oldest
 * browser tab still running it, and a client-side fix cannot reach a tab that
 * never reloads — so the ceiling has to live here. See ingestRateLimiter.mjs.
 */
const rateLimiter = createIngestRateLimiter();
const flightSampleRateLimiter = createIngestRateLimiter({ capacity: 180, refillPerMinute: 120 });
/** Process-wide: a page resends what it wrote into a socket that died (see eventIdFilter.mjs). */
const eventIdFilter = createEventIdFilter();

/** Test seam: how many repeats were dropped, and the filter itself. */
export function __eventIdFilterStats() { return eventIdFilter.stats(); }
export function __resetEventIdFilter() { eventIdFilter.reset(); }

function limiterFor(event) {
  return event?.event === 'skyline_glider.flight.sample' ? flightSampleRateLimiter : rateLimiter;
}

/** Test seam: exercise the same routing policy used by ingestion. */
export function __checkIngestRateLimit(event) { return limiterFor(event).check(event); }

/** Test seam: drop all accumulated buckets. */
export function __resetIngestRateLimiter() {
  rateLimiter.reset();
  flightSampleRateLimiter.reset();
}

export function ingestFrontendLogs(payload, clientMeta = {}, hooks = {}) {
  if (!isLoggingInitialized()) {
    process.stderr.write('[LogIngestion] Dispatcher not initialized, dropping events\n');
    return 0;
  }

  const { onEvent } = hooks;
  const dispatcher = getDispatcher();
  const events = normalizePayload(payload);

  let processed = 0;
  for (const event of events) {
    // A repeat of an event already received is dropped before anything sees it.
    if (!eventIdFilter.admit(event)) continue;
    const normalized = normalizeEvent(event, clientMeta);
    if (normalized) {
      if (typeof onEvent === 'function') {
        try {
          onEvent(normalized);
        } catch (err) {
          process.stderr.write(`[LogIngestion] onEvent hook threw: ${err?.message || err}\n`);
        }
      }

      // Input-channel telemetry bypasses the semantic pipeline (dispatcher +
      // session-file) and routes straight to the .events stream transport.
      // It is also exempt from rate limiting: it is high-volume by design and
      // never reaches the log store the limiter exists to protect.
      if (isInputChannel(normalized)) {
        const eft = getSessionEventsFileTransport();
        if (eft) eft.write(normalized);
        processed++;
        continue;
      }

      // A flood is contained to the client producing it — see ingestRateKey.
      // The summary is dispatched even when the event itself is dropped, so a
      // suppressed stretch is visible as a count rather than as a silent gap.
      const { allow, summary } = __checkIngestRateLimit(normalized);
      if (summary) dispatcher.dispatch(summary);
      if (!allow) {
        // Counted as processed: it was received and accounted for, and the
        // caller's number is a receipt, not a promise that it was retained.
        processed++;
        continue;
      }

      dispatcher.dispatch(normalized);

      // Write to session file if sessionLog flag is set
      const sft = getSessionFileTransport();
      if (sft && normalized.context?.sessionLog) {
        sft.write(normalized);
      }

      processed++;
    }
  }

  return processed;
}

function normalizePayload(payload) {
  if (!payload) return [];

  if (Array.isArray(payload.events)) {
    return payload.events.map(unwrapEvent);
  }

  if (payload.topic === 'logging' && Array.isArray(payload.events)) {
    return payload.events.map(unwrapEvent);
  }

  if (payload.source === 'playback-logger') {
    return [unwrapPlaybackLoggerEvent(payload)];
  }

  if (payload.event && typeof payload.event === 'object') {
    return [unwrapEvent(payload)];
  }

  if (typeof payload.event === 'string') {
    return [payload];
  }

  return [payload];
}

function unwrapEvent(wrapper) {
  if (!wrapper) return wrapper;

  if (wrapper.event && typeof wrapper.event === 'object' && wrapper.event.event) {
    return { ...wrapper, ...wrapper.event };
  }

  return wrapper;
}

function unwrapPlaybackLoggerEvent(payload) {
  return {
    ts: payload.timestamp || payload.ts,
    level: payload.level || 'info',
    event: payload.event,
    data: payload.payload || payload.data || {},
    context: {
      ...payload.context,
      channel: 'playback'
    },
    tags: payload.tags || []
  };
}

function normalizeEvent(event, clientMeta = {}) {
  if (!event) return null;

  const eventName = typeof event.event === 'string' && event.event.length > 0
    ? event.event
    : 'frontend.unknown';

  return {
    ts: event.ts || event.timestamp || formatLocalTimestamp(),
    level: normalizeLevel(event.level),
    event: eventName,
    message: event.message,
    data: event.data || event.payload || {},
    context: {
      source: 'frontend',
      app: event.context?.app || event.context?.logger || 'frontend',
      ...normalizeSource(event.context),
      ip: clientMeta.ip,
      userAgent: clientMeta.userAgent,
      // Test harness traffic (headless browsers), whatever bundle sent it.
      ...(HARNESS_UA.test(clientMeta.userAgent || '') ? { harness: true } : {}),
      // Sent again after the socket it first went out on died: it may arrive late.
      ...(event.redelivered === true ? { redelivered: true } : {}),
    },
    tags: event.tags || []
  };
}

/**
 * `context.source` says which KIND of client wrote the line. Components had
 * been putting their own names there (`PlayerOverlayLoading`, `FitnessContext`,
 * `VoiceMemoRecorder`…, 4K lines a week), so `context.source:frontend` silently
 * missed them. A value outside the client kinds moves to `component` (unless
 * one is already set) and the source stays `frontend`.
 */
const HARNESS_UA = /HeadlessChrome|Playwright|HeadlessFirefox/i;
const CLIENT_SOURCES = new Set(['frontend', 'android', 'piano-bridge', 'satellite', 'playback-hub']);
function normalizeSource(context) {
  if (!context || typeof context !== 'object') return {};
  const { source, ...rest } = context;
  if (source == null || CLIENT_SOURCES.has(source)) return context;
  return { ...rest, component: rest.component ?? String(source) };
}

function normalizeLevel(level) {
  const normalized = String(level || 'info').toLowerCase();
  if (['debug', 'info', 'warn', 'error'].includes(normalized)) {
    return normalized;
  }
  return 'info';
}

export default ingestFrontendLogs;

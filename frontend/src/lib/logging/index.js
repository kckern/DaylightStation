// DaylightLogger - Frontend core
// Minimal structured logger with pluggable transports

const LEVELS = ['debug', 'info', 'warn', 'error'];
const LEVEL_PRIORITY = LEVELS.reduce((acc, level, idx) => ({ ...acc, [level]: idx }), {});

const defaultFormatter = (event) => event;

const formatArg = (arg) => {
  if (typeof arg === 'string') return arg;
  try { return JSON.stringify(arg); }
  catch (_) { return String(arg); }
};

// Under vitest, write through console so the runner can attribute the line to
// its test and `silent: 'passed-only'` can keep a passing run quiet (direct
// stream writes bypass both, and buried real failures in the gate's output).
const UNDER_VITEST = typeof process !== 'undefined' && !!process.env?.VITEST;

const devOutput = (level, ...args) => {
  const message = args.map(formatArg).join(' ');
  if (UNDER_VITEST) {
    (level === 'error' ? console.error : level === 'warn' ? console.warn : console.log)(message);
    return;
  }
  const stream = (level === 'error' || level === 'warn') && typeof process !== 'undefined' && process.stderr
    ? process.stderr
    : (typeof process !== 'undefined' && process.stdout ? process.stdout : null);
  if (stream && typeof stream.write === 'function') {
    stream.write(`${message}\n`);
    return;
  }
  if (typeof window !== 'undefined' && typeof window.postMessage === 'function') {
    window.postMessage({ type: 'daylight-log', level, message }, '*');
  }
};

const isLevelEnabled = (currentLevel, targetLevel) => {
  const cur = LEVEL_PRIORITY[currentLevel] ?? LEVEL_PRIORITY.info;
  const tgt = LEVEL_PRIORITY[targetLevel] ?? LEVEL_PRIORITY.info;
  return tgt >= cur;
};

const validateEvent = (evt) => {
  if (!evt || typeof evt.event !== 'string' || !evt.event.length) {
    throw new Error('LogEvent must include an event name');
  }
  return evt;
};

// Shared rate-limit state for sampled() across all loggers (mirrors Logger.js)
const SAMPLING_WINDOW_MS = 60000;
const samplingState = new Map();

const accumulateSampledData = (aggregated, data) => {
  for (const [key, value] of Object.entries(data || {})) {
    if (typeof value === 'number') {
      aggregated[key] = (aggregated[key] || 0) + value;
    } else if (typeof value === 'string') {
      if (!aggregated[key]) aggregated[key] = {};
      const counts = aggregated[key];
      if (Object.keys(counts).length < 20) {
        counts[value] = (counts[value] || 0) + 1;
      } else {
        counts['__other__'] = (counts['__other__'] || 0) + 1;
      }
    }
  }
};

/**
 * A bounded queue that says what it threw away.
 *
 * Both WS transports keep a ring and, when it is full, discard the OLDEST
 * queued event. During a storm that is the beginning of the incident — the
 * part you most want — and it went with no counter and no marker, so a log
 * with a hole in it read exactly like a log with nothing missing.
 *
 * So: count the drops, and hand a synthetic `logging.transport.overflow` event
 * to the socket alongside the survivors, so the gap is visible in the stream
 * rather than only in a counter someone has to think to go and read.
 *
 * The marker is held OUTSIDE the ring and attached at take() time. Keeping it
 * in the ring was the obvious design and it is wrong: the marker is by
 * definition the oldest thing in a full queue, so the next drop evicts the
 * record of the gap and the hole goes back to being invisible. Outside the
 * ring it costs no capacity and cannot be evicted.
 *
 * One marker per flush, its count updated in place while the burst continues —
 * a marker per dropped event would be a second flood on top of the first. The
 * count is cumulative for the transport's life, so two bursts are still
 * distinguishable by the number climbing.
 *
 * @param {number} maxQueue - ring capacity (0 or less disables queueing)
 * @param {string} transportName - carried on the marker, so two transports
 *   overflowing are distinguishable
 * @param {(event: object) => object} wrapMarker - wraps the synthetic event in
 *   whatever envelope this transport's queue holds (the two differ)
 */
function createBoundedRing(maxQueue, transportName, wrapMarker) {
  const items = [];
  let dropped = 0;
  let pendingMarker = null; // mutated in place until a take() carries it away

  return {
    get length() { return items.length; },
    get dropped() { return dropped; },

    push(wrapped) {
      if (maxQueue <= 0) return;
      if (items.length >= maxQueue) {
        items.shift();
        dropped += 1;
        if (pendingMarker) {
          pendingMarker.data.droppedCount = dropped;
        } else {
          pendingMarker = {
            ts: new Date().toISOString(),
            level: 'warn',
            event: 'logging.transport.overflow',
            data: { droppedCount: dropped, maxQueue, transport: transportName },
            // The marker adopts the identity of the stream whose events went
            // missing. Without it the context would be bare, and the backend
            // files an event only when its context carries app + sessionLog —
            // so the one event you most want in the durable per-app log would
            // be discarded by the very gate this tier just taught to count.
            context: { ...(wrapped?.event?.context || {}), logger: 'transport' },
            tags: [],
            source: 'frontend',
          };
        }
      }
      items.push(wrapped);
    },

    /**
     * Remove and return up to `n` entries, oldest first, with any outstanding
     * overflow marker at the FRONT — the events it is warning about went
     * missing before the ones that survived.
     */
    take(n) {
      const batch = items.splice(0, n);
      if (pendingMarker) {
        batch.unshift(wrapMarker(pendingMarker));
        pendingMarker = null;
      }
      return batch;
    },

    stats() { return { queued: items.length, dropped, maxQueue }; },
  };
}

/** How far back a dead socket's writes are resent. The page can go ~45 s
 *  without noticing a dead socket (WebSocketService's stale check), so the
 *  window covers that with room to spare. */
/**
 * A per-event id, so a resent event can be told from a new one (the backend
 * drops a repeat). Unique per page load: a random page prefix and a counter.
 */
const EID_PREFIX = Math.random().toString(36).slice(2, 10);
let eidCounter = 0;
export const newEventId = () => `${EID_PREFIX}-${(eidCounter += 1).toString(36)}`;

export const REDELIVERY_WINDOW_MS = 60_000;
const REDELIVERY_MAX_PAYLOADS = 200;

/**
 * Sends again what was written into a socket that then turned out to be dead.
 *
 * A socket can look open to the page while the far end is already gone: a
 * backend restart behind the proxy leaves it writable for seconds until the
 * close arrives. Every write in that stretch was lost, and nothing said so;
 * on 2026-12-01 the one destination change that explained a play landing on
 * the piano tablet went that way. So each write made into an open socket is
 * remembered for a minute, and when the socket reports closed the remembered
 * writes are handed back to the service, which queues them for the reconnect.
 * Some of them had in fact arrived: each event carries an `eid`, and the
 * backend drops a repeat (eventIdFilter.mjs). Resent events carry
 * `redelivered: true`, behind one `logging.transport.redelivered` marker with
 * the count, so a late arrival is visible as late.
 *
 * Writes the service only queued (socket already closed) are not remembered:
 * the service holds those itself and sends them on reconnect.
 *
 * @param {{ transportName: string, wrapMarker: (event: object) => object }} options
 */
function createRedelivery({ transportName, wrapMarker }) {
  let written = []; // { payload, at }, oldest first
  let wasConnected = null;
  let attachedTo = null;

  const prune = (now) => {
    written = written.filter((w) => now - w.at <= REDELIVERY_WINDOW_MS);
    if (written.length > REDELIVERY_MAX_PAYLOADS) written.splice(0, written.length - REDELIVERY_MAX_PAYLOADS);
  };
  const markEvent = (evt) => ({ ...evt, redelivered: true });
  const mark = (payload) => (Array.isArray(payload.events)
    ? { ...payload, events: payload.events.map((w) => ({ ...w, event: markEvent(w.event) })) }
    : { ...payload, event: markEvent(payload.event) });
  const eventsOf = (payload) => (Array.isArray(payload.events) ? payload.events.map((w) => w.event) : [payload.event]);

  const redeliver = (ws) => {
    prune(Date.now());
    if (!written.length) return;
    const payloads = written.map((w) => w.payload);
    written = [];
    const events = payloads.flatMap(eventsOf).filter(Boolean);
    const marker = {
      ts: new Date().toISOString(),
      level: 'warn',
      event: 'logging.transport.redelivered',
      data: { count: events.length, windowMs: REDELIVERY_WINDOW_MS, transport: transportName },
      // The identity of the stream being resent, so the backend files the marker with it.
      context: { ...(events[0]?.context || {}), logger: 'transport' },
      tags: [],
      source: 'frontend',
    };
    try {
      ws.send(wrapMarker(marker));
      for (const payload of payloads) ws.send(mark(payload));
    } catch (err) {
      devOutput('warn', '[DaylightLogger] redelivery failed', err);
    }
  };

  return {
    /** Watch the service's connection status, once per service. */
    attach(ws) {
      if (!ws || attachedTo === ws || typeof ws.onStatusChange !== 'function') return;
      attachedTo = ws;
      ws.onStatusChange(({ connected }) => {
        if (wasConnected === true && connected === false) redeliver(ws);
        wasConnected = connected;
      });
    },
    /** Remember a payload the service wrote into an open socket just now. */
    record(payload, wroteNow) {
      if (wroteNow !== true) return;
      const now = Date.now();
      written.push({ payload, at: now });
      prune(now);
    },
  };
}

function consoleTransport() {
  return {
    name: 'console',
    send: (evt) => {
      devOutput(evt.level, '[DaylightLogger]', JSON.stringify(evt));
    }
  };
}

function createWebSocketTransport(options = {}) {
  if (typeof window === 'undefined') return null;

  const {
    topic = 'logging',
    maxQueue = 200
  } = options;

  let wsServiceInstance = null;
  const ring = createBoundedRing(maxQueue, 'ws', (evt) => ({ topic, event: evt }));
  const redelivery = createRedelivery({ transportName: 'ws', wrapMarker: (evt) => ({ topic, event: evt }) });

  // Dynamically import shared WebSocketService to avoid circular deps
  const getWsService = async () => {
    if (wsServiceInstance) return wsServiceInstance;
    try {
      const { wsService } = await import('../../services/WebSocketService.js');
      wsServiceInstance = wsService;
      redelivery.attach(wsService);
      // Ensure connection is established for logging transport
      if (typeof wsService.connect === 'function') {
        wsService.connect();
      }
      return wsServiceInstance;
    } catch (err) {
      devOutput('error', '[DaylightLogger] Failed to load WebSocketService', err);
      return null;
    }
  };

  const flush = async () => {
    const ws = await getWsService();
    if (!ws) return;

    // take() can hand back more than asked for — an overflow marker rides
    // along at the front — so send whatever it returns, not just its head.
    while (ring.length) {
      for (const payload of ring.take(1)) {
        try {
          redelivery.record(payload, ws.send(payload));
        } catch (err) {
          devOutput('warn', '[DaylightLogger] WS send failed', err);
          return;
        }
      }
    }
  };

  return {
    name: 'ws',
    send: (evt) => {
      ring.push({ topic, event: evt });
      flush();
    },
    flush,
    getStats: () => ring.stats()
  };
}

// Buffering transport that batches events before sending over WebSocket
function createBufferingWebSocketTransport(options = {}) {
  if (typeof window === 'undefined') return null;

  const {
    topic = 'logging',
    maxQueue = 500,
    batchSize = 20,
    flushInterval = 1000
  } = options;

  let wsServiceInstance = null;
  let flushTimer = null;
  const ring = createBoundedRing(maxQueue, 'ws-buffered', (evt) => ({ event: evt }));
  const redelivery = createRedelivery({ transportName: 'ws-buffered', wrapMarker: (evt) => ({ topic, events: [{ event: evt }] }) });

  // Dynamically import shared WebSocketService to avoid circular deps
  const getWsService = async () => {
    if (wsServiceInstance) return wsServiceInstance;
    try {
      const { wsService } = await import('../../services/WebSocketService.js');
      wsServiceInstance = wsService;
      redelivery.attach(wsService);
      // Ensure connection is established for logging transport
      if (typeof wsService.connect === 'function') {
        wsService.connect();
      }
      return wsServiceInstance;
    } catch (err) {
      devOutput('error', '[DaylightLogger] Failed to load WebSocketService', err);
      return null;
    }
  };

  const sendBatch = async (batch) => {
    if (!batch.length) return;
    const ws = await getWsService();
    if (!ws) return;
    
    try {
      const payload = { topic, events: batch };
      redelivery.record(payload, ws.send(payload));
    } catch (err) {
      devOutput('warn', '[DaylightLogger] WS batch send failed', err);
    }
  };

  const flush = async () => {
    if (!ring.length) return;
    const batch = ring.take(batchSize);
    await sendBatch(batch);
    if (ring.length) {
      // keep flushing until drained
      await flush();
    }
  };

  const scheduleFlush = () => {
    if (flushTimer) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      flush();
    }, flushInterval);
  };

  return {
    name: 'ws-buffered',
    send: (evt) => {
      ring.push({ event: evt });
      if (ring.length >= batchSize) {
        flush();
      } else {
        scheduleFlush();
      }
    },
    flush,
    getStats: () => ring.stats()
  };
}

function createLogger({ name = 'frontend', context = {}, level = 'info', transports = [consoleTransport()], formatter = defaultFormatter, sampling = null } = {}) {
  const baseContext = { logger: name, ...context };

  const shouldSample = (sample) => {
    if (!sample) return false;
    const rate = typeof sample === 'number' ? sample : sample.rate;
    if (!Number.isFinite(rate)) return false;
    return Math.random() > Math.max(0, Math.min(1, rate));
  };

  const emit = (levelName, eventName, data = {}, options = {}) => {
    if (!isLevelEnabled(level, levelName)) return;
    const sampledOut = shouldSample(options.sampleRate || sampling);
    if (sampledOut) return;
    const evt = {
      eid: newEventId(),
      ts: new Date().toISOString(),
      level: levelName,
      event: eventName,
      message: options.message,
      data: data || {},
      context: { ...baseContext, ...(options.context || {}) },
      tags: options.tags || [],
      source: options.source || 'frontend'
    };
    validateEvent(evt);
    const formatted = formatter(evt);
    transports.filter(Boolean).forEach((t) => {
      try {
        t.send(formatted);
      } catch (err) {
        devOutput('warn', '[DaylightLogger] transport failure', t.name, err);
      }
    });
  };

  // Rate-limited emit with optional aggregation of skipped events (mirrors Logger.js)
  const sampled = (eventName, data = {}, options = {}) => {
    const { maxPerMinute = 20, aggregate = true, level: sampledLevel = 'info' } = options;
    const now = Date.now();
    let state = samplingState.get(eventName);

    // New window or first call: flush previous window's aggregate
    if (!state || now - state.windowStart >= SAMPLING_WINDOW_MS) {
      if (state?.skipped > 0 && aggregate) {
        emit('info', `${eventName}.aggregated`, {
          sampledCount: state.count,
          skippedCount: state.skipped,
          window: '60s',
          aggregated: state.aggregated
        });
      }
      state = { count: 0, skipped: 0, aggregated: {}, windowStart: now };
      samplingState.set(eventName, state);
    }

    // Within budget: log normally
    if (state.count < maxPerMinute) {
      state.count += 1;
      emit(sampledLevel, eventName, data);
      return;
    }

    // Over budget: accumulate for summary
    state.skipped += 1;
    if (aggregate) accumulateSampledData(state.aggregated, data);
  };

  const child = (childContext = {}) => createLogger({ name, context: { ...baseContext, ...childContext }, level, transports, formatter, sampling });

  return {
    log: emit,
    debug: (eventName, data, opts) => emit('debug', eventName, data, opts),
    info: (eventName, data, opts) => emit('info', eventName, data, opts),
    warn: (eventName, data, opts) => emit('warn', eventName, data, opts),
    error: (eventName, data, opts) => emit('error', eventName, data, opts),
    sampled,
    child
  };
}

export { createLogger, consoleTransport, createWebSocketTransport, createBufferingWebSocketTransport };
export default createLogger;

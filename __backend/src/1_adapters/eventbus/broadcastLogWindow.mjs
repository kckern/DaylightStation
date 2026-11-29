/**
 * broadcastLogWindow — how the event bus accounts for what it broadcast.
 *
 * Until 2026-11-28 every broadcast wrote its own info line. That one event was
 * 39.5% of the log store (1.22M lines a week), almost all of it pressure-mat,
 * fitness, transport-health, playback-hub and MIDI ticks, a second apart and
 * identical but for the time. A line per tick answers nothing a per-minute
 * count does not, and it buried the topics where one push IS the story (a
 * story read on `reading:livingroom`, a coins change on `school`).
 *
 * So the bus records every broadcast here:
 *  - a topic still under its per-minute line budget gets its own line, as
 *    before, carrying the push's `event` and `learnerId`;
 *  - a STREAM topic never does: it is telemetry by design;
 *  - every topic is counted, and once a minute one `eventbus.window` line
 *    gives per-topic { count, sent, unheard } for whatever went unlined.
 *
 * `unheard` counts broadcasts that reached no client — the one fact about a
 * stream topic worth seeing, because a display that stopped subscribing looks
 * exactly like one that is fine.
 *
 * @module infrastructure/eventbus/broadcastLogWindow
 */

/** High-rate telemetry topics: counted, never lined individually. */
export const STREAM_TOPICS = new Set([
  'pressure-mat',
  'fitness',
  'fitness.transport.health',
  'playback-hub:status',
  'midi',
  'vibration',
  'food-scale',
  'bt.scan.progress',
  'bt.pair.progress',
]);

const DEFAULT_WINDOW_MS = 60_000;
const DEFAULT_LINES_PER_TOPIC = 10;

/**
 * @param {Object} options
 * @param {Object} options.logger
 * @param {() => number} [options.clock]
 * @param {number} [options.windowMs]
 * @param {number} [options.linesPerTopic] - individual lines per topic per window
 */
export function createBroadcastLogWindow({
  logger,
  clock = Date.now,
  windowMs = DEFAULT_WINDOW_MS,
  linesPerTopic = DEFAULT_LINES_PER_TOPIC,
} = {}) {
  let windowStart = clock();
  /** topic -> { count, sent, unheard, lined } */
  let topics = new Map();

  function flush() {
    const now = clock();
    const summary = {};
    let any = false;
    for (const [topic, t] of topics) {
      // A topic whose every broadcast already has its own line needs no summary.
      if (t.count === t.lined) continue;
      summary[topic] = { count: t.count, sent: t.sent, unheard: t.unheard };
      any = true;
    }
    if (any) {
      logger.info?.('eventbus.window', { windowMs: now - windowStart, topics: summary });
    }
    topics = new Map();
    windowStart = now;
  }

  function flushIfDue() {
    if (clock() - windowStart >= windowMs) flush();
  }

  /**
   * @param {Object} entry
   * @param {string} entry.topic
   * @param {number} entry.sentCount
   * @param {number} entry.clientCount
   * @param {string|null} [entry.event]
   * @param {string|null} [entry.learnerId]
   */
  function record({ topic, sentCount, clientCount, event = null, learnerId = null }) {
    flushIfDue();
    let t = topics.get(topic);
    if (!t) { t = { count: 0, sent: 0, unheard: 0, lined: 0 }; topics.set(topic, t); }
    t.count += 1;
    t.sent += sentCount;
    if (sentCount === 0) t.unheard += 1;
    if (STREAM_TOPICS.has(topic) || t.lined >= linesPerTopic) return;
    t.lined += 1;
    logger.info?.('eventbus.broadcast', { topic, event, learnerId, sentCount, clientCount });
  }

  return { record, flush, flushIfDue };
}

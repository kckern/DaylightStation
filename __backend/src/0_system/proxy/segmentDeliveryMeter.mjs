/**
 * segmentDeliveryMeter — delivery rate of a segmented (HLS/DASH) stream, per
 * transcode session, as seen by the proxy.
 *
 * streamTransferMeter answers "how fast did this one long transfer go". A
 * segmented stream is many short responses, each too small to log, and the
 * question is different: is the upstream producing MEDIA as fast as it plays?
 * On 2026-11-27 a re-encode delivered ~3 s of media every ~4.4 s (0.68x real
 * time) and the proxy logged nothing, because only direct-play files were
 * metered.
 *
 * Per session key (the caller's choice; an adapter names the session):
 *
 *   proxy.transcode.progress  at most every PROGRESS_EVERY_MS, at a segment end
 *   proxy.transcode.transfer  once, when the session has been idle IDLE_FINAL_MS
 *                             (reason 'idle'), was evicted to stay under
 *                             maxSessions ('evicted'), or held a request open
 *                             STUCK_MS ('stuck')
 *
 * `mediaSecondsPerWallSecond` = media seconds of completed segments / wall
 * seconds from the first segment request to the last segment end. Below 1 the
 * upstream is not keeping up — unless the player stopped asking (paused, buffer
 * full); `firstByteMs*` (request -> first byte, which for a live encode is the
 * encoder's wait) tells those apart: a player that stops asking does not make
 * a segment slower to start.
 *
 * Pure accounting with an injected clock; the caller feeds it requests and
 * calls sweep() periodically. Bounded: at most maxSessions sessions and
 * LATENCY_CAP latencies per window and per session.
 */
export const PROGRESS_EVERY_MS = 30_000;
export const IDLE_FINAL_MS = 60_000;
export const STUCK_MS = 10 * 60_000;
export const DEFAULT_MAX_SESSIONS = 32;
const LATENCY_CAP = 256;

const round = (n, places) => {
  const f = 10 ** places;
  return Math.round(n * f) / f;
};
const kbps = (bytes, ms) => (ms > 0 ? Math.round((bytes * 8) / ms) : null);

function percentiles(list) {
  if (!list.length) return { p50: null, max: null };
  const sorted = [...list].sort((a, b) => a - b);
  return { p50: sorted[Math.floor((sorted.length - 1) / 2)], max: sorted[sorted.length - 1] };
}

function pushCapped(list, value) {
  list.push(value);
  if (list.length > LATENCY_CAP) list.shift();
}

function newCounters() {
  return { segments: 0, aborted: 0, bytes: 0, mediaSeconds: 0, latencies: [] };
}

/**
 * @param {Object} [options]
 * @param {() => number} [options.now]
 * @param {(event: string, row: Object) => void} options.onRow
 * @param {number} [options.maxSessions]
 * @param {number} [options.progressEveryMs]
 * @param {number} [options.idleFinalMs]
 */
export function createSegmentDeliveryMeter({
  now = () => Date.now(),
  onRow,
  maxSessions = DEFAULT_MAX_SESSIONS,
  progressEveryMs = PROGRESS_EVERY_MS,
  idleFinalMs = IDLE_FINAL_MS,
} = {}) {
  /** key -> session; Map order = least recently active first (re-inserted on activity). */
  const sessions = new Map();
  const emit = (event, row) => { try { onRow?.(event, row); } catch { /* telemetry never throws */ } };

  const touch = (key, s, t) => {
    s.lastActivityMs = t;
    sessions.delete(key);
    sessions.set(key, s);
  };

  const rate = (media, known, ms) => (known && ms > 0 ? round(media / (ms / 1000), 3) : null);

  function snapshot(s, t) {
    const endMs = s.lastEndMs ?? t;
    const wallMs = Math.max(0, endMs - s.firstStartMs);
    const lat = percentiles(s.total.latencies);
    return {
      ...s.base,
      segments: s.total.segments,
      aborted: s.total.aborted,
      bytes: s.total.bytes,
      mediaSeconds: s.mediaKnown ? round(s.total.mediaSeconds, 3) : null,
      mediaSecondsSource: s.mediaSecondsSource,
      wallSeconds: round(wallMs / 1000, 1),
      mediaSecondsPerWallSecond: rate(s.total.mediaSeconds, s.mediaKnown, wallMs),
      kbps: kbps(s.total.bytes, wallMs),
      firstByteMsP50: lat.p50,
      firstByteMsMax: lat.max,
      firstIndex: s.firstIndex,
      lastIndex: s.lastIndex,
      indexJumps: s.indexJumps,
    };
  }

  function finalize(key, reason, t) {
    const s = sessions.get(key);
    if (!s) return;
    sessions.delete(key);
    emit('proxy.transcode.transfer', { ...snapshot(s, t), final: true, reason });
  }

  function progressIfDue(s, t) {
    if (t - s.lastProgressMs < progressEveryMs) return;
    const windowMs = t - s.windowStartMs;
    const lat = percentiles(s.window.latencies);
    emit('proxy.transcode.progress', {
      ...snapshot(s, t),
      final: false,
      windowSegments: s.window.segments,
      windowMediaSecondsPerWallSecond: rate(s.window.mediaSeconds, s.mediaKnown, windowMs),
      windowKbps: kbps(s.window.bytes, windowMs),
      firstByteMsP50: lat.p50,
      firstByteMsMax: lat.max,
    });
    s.window = newCounters();
    s.windowStartMs = t;
    s.lastProgressMs = t;
  }

  function sweep() {
    const t = now();
    for (const [key, s] of [...sessions]) {
      const idle = t - s.lastActivityMs;
      if (s.inFlight === 0 && idle >= idleFinalMs) finalize(key, 'idle', t);
      else if (s.inFlight > 0 && idle >= STUCK_MS) finalize(key, 'stuck', t);
    }
  }

  /**
   * A segment request has been answered (headers in).
   * @param {{key: string, index: number|null, mediaSeconds: number|null,
   *   mediaSecondsSource?: string, base?: Object, requestStartedAtMs?: number}} seg
   */
  function start({ key, index = null, mediaSeconds = null, mediaSecondsSource = null, base = {}, requestStartedAtMs }) {
    const t = now();
    const startedAt = Number.isFinite(requestStartedAtMs) ? requestStartedAtMs : t;
    let s = sessions.get(key);
    if (!s) {
      sweep();
      while (sessions.size >= Math.max(1, maxSessions)) finalize(sessions.keys().next().value, 'evicted', t);
      s = {
        base,
        firstStartMs: startedAt,
        lastEndMs: null,
        lastActivityMs: t,
        lastProgressMs: startedAt,
        windowStartMs: startedAt,
        inFlight: 0,
        mediaKnown: true,
        mediaSecondsSource: mediaSeconds == null ? null : mediaSecondsSource,
        firstIndex: index,
        lastIndex: null,
        indexJumps: 0,
        total: newCounters(),
        window: newCounters(),
      };
    }
    if (Number.isFinite(index) && Number.isFinite(s.lastIndex)
      && index !== s.lastIndex && index !== s.lastIndex + 1) s.indexJumps += 1;
    if (Number.isFinite(index)) s.lastIndex = index;
    s.inFlight += 1;
    touch(key, s, t);

    let firstByteSeen = false;
    let ended = false;
    return {
      data(len) {
        if (ended || !sessions.has(key)) return;
        const tt = now();
        if (!firstByteSeen) {
          firstByteSeen = true;
          const ms = Math.max(0, tt - startedAt);
          pushCapped(s.total.latencies, ms);
          pushCapped(s.window.latencies, ms);
        }
        const n = Number(len) || 0;
        s.total.bytes += n;
        s.window.bytes += n;
        touch(key, s, tt);
      },
      end({ completed } = {}) {
        if (ended) return;
        ended = true;
        if (sessions.get(key) !== s) return; // evicted while in flight
        const tt = now();
        s.inFlight = Math.max(0, s.inFlight - 1);
        if (completed === true) {
          s.total.segments += 1;
          s.window.segments += 1;
          if (Number.isFinite(mediaSeconds)) {
            s.total.mediaSeconds += mediaSeconds;
            s.window.mediaSeconds += mediaSeconds;
          } else {
            s.mediaKnown = false;
          }
          s.lastEndMs = tt;
        } else {
          s.total.aborted += 1;
          s.window.aborted += 1;
        }
        touch(key, s, tt);
        progressIfDue(s, tt);
      },
    };
  }

  return { start, sweep, size: () => sessions.size };
}

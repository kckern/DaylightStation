const DEFAULT_THRESHOLD_MS = 6 * 3600_000;

export function createRelayWatchdog({
  relayGateway,
  sources = {},
  onStale,
  onRecover,
  onBoot,
  clock = Date,
  logger = console,
} = {}) {
  if (!relayGateway?.subscribe) {
    throw new Error('createRelayWatchdog: relayGateway required');
  }

  const seen = new Map();
  // When THIS process started watching. After a deploy `seen` is empty, so a
  // board's first hello cannot be compared with a previous boot count. It is
  // only a reboot when the board's own uptime says it came up after we did;
  // otherwise it is a first sighting of a board that was already running.
  // (2026-12-02: every deploy logged `relay_watchdog.boot` for a board that had
  // been up for days, and an incident review read it as "the relay rebooted".)
  const startedAt = clock.now();

  relayGateway.subscribe(sources, (signal) => {
    const source = signal.relayId;
    const now = clock.now();
    const prev = seen.get(source);
    // Replacing the entry also clears `alerted`, which is what re-arms the
    // watchdog for the next outage. `bootCount` rides along so a repeating
    // heartbeat isn't mistaken for a fresh reboot.
    const bootCount = Number.isFinite(signal.bootCount) ? signal.bootCount : prev?.bootCount;
    seen.set(source, { lastSeenAt: now, bootCount });

    // A hello frame carries the board's post-mortem. Report it when the boot
    // counter MOVES — the frame itself repeats every 60s.
    const firstSight = prev?.bootCount === undefined;
    const bootedSinceWeStarted = Number.isFinite(signal.uptimeS) && signal.uptimeS * 1000 <= now - startedAt;
    if (signal.kind === 'hello' && firstSight && !bootedSinceWeStarted && bootCount !== undefined) {
      logger.info?.('relay_watchdog.first_seen', {
        source, label: sources[source]?.label || source, bootCount, lastReset: signal.lastReset, uptimeS: signal.uptimeS ?? null,
      });
    } else if (signal.kind === 'hello' && bootCount !== prev?.bootCount) {
      const boot = { source, label: sources[source]?.label || source, bootCount, lastReset: signal.lastReset,
        ...(Number.isFinite(signal.uptimeS) ? { uptimeS: signal.uptimeS } : {}) };
      logger.info?.('relay_watchdog.boot', boot);
      try {
        onBoot?.(boot);
      } catch (err) {
        logger.warn?.('relay_watchdog.boot_handler_failed', { source, error: err.message });
      }
    }
    if (prev?.alerted) {
      const silentMs = now - prev.lastSeenAt;
      logger.info?.('relay_watchdog.recovered', { source, silentMs });
      try {
        onRecover?.({ source, label: sources[source]?.label || source, silentMs });
      } catch (err) {
        logger.warn?.('relay_watchdog.recover_handler_failed', { source, error: err.message });
      }
    }
  });

  const check = (nowMs = clock.now()) => {
    for (const [source, entry] of seen) {
      if (entry.alerted) continue;
      const thresholdMs = Number(sources[source]?.thresholdMs) || DEFAULT_THRESHOLD_MS;
      const silentMs = nowMs - entry.lastSeenAt;
      if (silentMs < thresholdMs) continue;
      entry.alerted = true;
      logger.warn?.('relay_watchdog.stale', { source, silentMs, thresholdMs });
      try {
        onStale?.({
          source,
          label: sources[source]?.label || source,
          lastSeenAt: entry.lastSeenAt,
          silentMs,
        });
      } catch (err) {
        logger.warn?.('relay_watchdog.stale_handler_failed', { source, error: err.message });
      }
    }
  };

  return { check };
}

export default createRelayWatchdog;

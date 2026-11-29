/**
 * Self-metered market grant for a surface that knows exactly when it is
 * playing (the browser emulator). Reports observed play to the market every
 * `everyMs`, and hands the market's answer to the caller:
 *   onStatus({ remainingMs, action: continue|warn|ask-cover|stop|closed, say })
 * Pure JS (no React) so the emulator widget can own its lifecycle.
 */
import getLogger from '@/lib/logging/Logger.js';
import { marketApi } from './marketApi.js';

let _logger;
const logger = () => (_logger ??= getLogger().child({ component: 'economy-grant-meter' }));

export function createGrantMeter({ grantId, isPlaying, onStatus, everyMs = 15000, now = () => Date.now() }) {
  let playedMs = 0;
  let lastTick = now();
  let timer = null;
  let closed = false;

  const tick = () => {
    const t = now();
    if (isPlaying()) playedMs += t - lastTick;
    lastTick = t;
  };

  const report = async () => {
    if (closed) return null;
    tick();
    const r = await marketApi.reportUsage(grantId, { observedPlayingMs: Math.round(playedMs), status: isPlaying() ? 'playing' : 'paused' });
    if (!r.ok) { logger().warn('grant.usage.failed', { grantId, code: r.code }); return null; }
    onStatus?.(r.value);
    if (r.value.action === 'stop' || r.value.action === 'closed') logger().info('grant.stop', { grantId, playedMs: Math.round(playedMs) });
    return r.value;
  };

  return {
    start() {
      lastTick = now();
      timer = setInterval(report, everyMs);
      logger().info('grant.meter.start', { grantId });
      return report();
    },
    /** Sample play-state changes promptly (pause/resume) so time is exact. */
    sample: tick,
    report,
    get playedMs() { return playedMs; },
    async close(reason = 'ended') {
      if (closed) return;
      tick();
      closed = true;
      clearInterval(timer);
      await marketApi.closeGrant(grantId, { reason, observedPlayingMs: Math.round(playedMs) });
      logger().info('grant.meter.closed', { grantId, reason, playedMs: Math.round(playedMs) });
    },
  };
}

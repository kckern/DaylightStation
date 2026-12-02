/**
 * Deferred logger for code that runs before the log dispatcher exists.
 *
 * ConfigService (and the secrets provider inside it) is built before logging
 * can be configured, because logging reads its config from ConfigService.
 * Events emitted that early are written to stdout/stderr at once (so a crash
 * during boot still shows them in `docker logs`) and also held; `flush()`
 * replays the held events through the real logger once the dispatcher is up,
 * so they reach the log store. After that, calls go straight through.
 */
import { isLoggingInitialized } from './dispatcher.mjs';

const LEVELS = ['debug', 'info', 'warn', 'error'];

/**
 * @param {() => object} makeLogger - returns the real logger (createLogger(...))
 * @param {object} [opts]
 * @param {(line: string, level: string) => void} [opts.write] - early output
 * @param {() => boolean} [opts.isReady]
 */
export function createDeferredLogger(makeLogger, { write, isReady = isLoggingInitialized } = {}) {
  const held = [];
  let real = null;
  const early = write ?? ((line, level) => {
    (level === 'error' || level === 'warn' ? process.stderr : process.stdout).write(`${line}\n`);
  });

  const emit = (level, event, data = {}) => {
    if (isReady()) {
      real ??= makeLogger();
      real[level](event, data);
      return;
    }
    held.push([level, event, data]);
    early(`[${level.toUpperCase()}] ${event} ${JSON.stringify(data)}`, level);
  };

  const logger = Object.fromEntries(LEVELS.map((level) => [level, (event, data) => emit(level, event, data)]));
  logger.flush = () => {
    if (!isReady() || held.length === 0) return 0;
    real ??= makeLogger();
    const events = held.splice(0);
    for (const [level, event, data] of events) real[level](event, { ...data, deferred: true });
    return events.length;
  };
  return logger;
}

export default createDeferredLogger;

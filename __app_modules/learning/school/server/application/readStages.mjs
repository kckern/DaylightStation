/**
 * The read stage timer's port. A cold day read (an uncached compute) runs in
 * one `run` scope; code inside it marks named `stage`s, and the adapter logs
 * one line when the scope settles. The application only sees this shape; the
 * async-context machinery lives in `adapters/observability/`.
 *
 * @typedef {object} ReadStages
 * @property {<T>(meta: {read: string, learnerId: string, key?: string}, fn: () => Promise<T>|T) => Promise<T>|T} run
 * @property {<T>(name: string, fn: () => Promise<T>|T) => Promise<T>|T} stage
 * @property {() => Map<unknown, unknown>|null} [scopeMemo] - the live scope's
 *   memo (null outside one): a store may share one read across the calls of a
 *   single cold compute. Keys and staleness are the store's own.
 */

/** @type {ReadStages} */
export const NO_READ_STAGES = Object.freeze({
  run: (meta, fn) => fn(),
  stage: (name, fn) => fn(),
  scopeMemo: () => null,
});

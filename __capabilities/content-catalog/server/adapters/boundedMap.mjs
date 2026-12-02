// __capabilities/content-catalog/server/adapters/boundedMap.mjs
// Reading many files without holding the event loop: a bounded map that yields
// between children. Readalong and singalong reads are partly synchronous (directory
// listings, YAML parsing); a Promise.all over 150 chapters ran them back to back and
// held the loop for over a second (boot warm-up of the text: source, 2026-12-01).

/** Resolves on the next turn of the event loop, after pending I/O callbacks. */
export function yieldToLoop() {
  return new Promise(resolve => setImmediate(resolve));
}

/**
 * `fn` over `items`, at most `limit` at once, the answers in input order. Each worker
 * yields to the event loop before every child, so a run of synchronous children never
 * holds it for more than one child. A child that throws rejects the map.
 * @template T, R
 * @param {T[]} items
 * @param {(item: T, index: number) => Promise<R>|R} fn
 * @param {{limit?: number}} [options]
 * @returns {Promise<R[]>}
 */
export async function mapBounded(items, fn, { limit = 8 } = {}) {
  const list = Array.from(items || []);
  const out = new Array(list.length);
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const i = next;
      next += 1;
      await yieldToLoop();
      out[i] = await fn(list[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), list.length) }, worker));
  return out;
}

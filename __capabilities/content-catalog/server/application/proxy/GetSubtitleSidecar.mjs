import { toWebVtt, decodeSubtitleBytes } from '../../domain/services/subtitleWebVtt.mjs';

const DEFAULT_CACHE_ENTRIES = 24;

/**
 * Application operation: one text subtitle stream as WebVTT, for the Player
 * to draw over the picture (a sidecar), so a subtitle never forces a re-mint
 * or a burn re-encode. Results are kept in a small in-memory LRU and
 * concurrent requests for one stream share one upstream read, so a remount or
 * a second screen never asks the media server again.
 */
export class GetSubtitleSidecar {
  #gateway;
  #logger;
  #maxEntries;
  #cache = new Map(); // key -> { vtt, sourceFormat, cueCount, codec, external }
  #inflight = new Map();

  constructor({ gateway, logger = null, maxEntries = DEFAULT_CACHE_ENTRIES } = {}) {
    if (!gateway || typeof gateway.read !== 'function') throw new Error('GetSubtitleSidecar requires gateway');
    this.#gateway = gateway;
    this.#logger = logger;
    this.#maxEntries = maxEntries;
  }

  /**
   * @param {{ ratingKey: string, streamId: string }} request
   * @returns {Promise<{ kind: 'found', vtt: string, sourceFormat: string, cueCount: number, cached: boolean }
   *   | { kind: 'not_found'|'unsupported'|'transient'|'unconfigured', reason?: string }>}
   */
  async execute({ ratingKey, streamId }) {
    const key = `${ratingKey}:${streamId}`;
    const hit = this.#cache.get(key);
    if (hit) {
      this.#cache.delete(key);
      this.#cache.set(key, hit);
      return { kind: 'found', ...hit, cached: true };
    }
    if (this.#inflight.has(key)) return this.#inflight.get(key);
    const pending = this.#load(key, ratingKey, streamId).finally(() => this.#inflight.delete(key));
    this.#inflight.set(key, pending);
    return pending;
  }

  async #load(key, ratingKey, streamId) {
    const read = await this.#gateway.read({ ratingKey, streamId });
    if (read?.kind !== 'found') return read ?? { kind: 'transient', reason: 'no-answer' };
    const { vtt, sourceFormat, cueCount } = toWebVtt(decodeSubtitleBytes(read.bytes), read.codec);
    if (cueCount === 0) {
      this.#logger?.warn?.('subtitle.sidecar.no-cues', { ratingKey, streamId, codec: read.codec, sourceFormat, bytes: read.bytes?.length ?? 0 });
      return { kind: 'not_found', reason: 'no-cues' };
    }
    const entry = { vtt, sourceFormat, cueCount, codec: read.codec, external: read.external };
    this.#cache.set(key, entry);
    while (this.#cache.size > this.#maxEntries) this.#cache.delete(this.#cache.keys().next().value);
    this.#logger?.info?.('subtitle.sidecar.converted', { ratingKey, streamId, codec: read.codec, external: read.external, sourceFormat, cueCount });
    return { kind: 'found', ...entry, cached: false };
  }
}

export default GetSubtitleSidecar;

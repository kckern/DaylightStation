import { checkPeaks } from '../../../domain/content-filter/clipPeaks.mjs';
import { clipWindows, missingWindows, parseClipFileName } from '../../../domain/content-filter/reviewClips.mjs';

/** A claimed batch the worker has not finished in this long is handed out again. */
export const CLIP_CLAIM_TTL_MS = 10 * 60e3;
/** A film whose clips all cover its list is still re-checked this often (the film copy may have been replaced). */
export const CLIP_RECHECK_MS = 6 * 3600e3;
/** All review clips together stay under this; least recently used go first. */
export const CLIP_STORE_MAX_BYTES = 4 * 1024 ** 3;
/** One clip is never larger than this (a 5-minute 480p clip is ~40 MB). */
export const CLIP_MAX_BYTES = 200 * 1024 ** 2;

/**
 * Review clips (Admin review, owner 2026-11-30): the app keeps the list of what each film needs,
 * hands the cutting to the filter worker over HTTP, stores what it sends back and evicts under a
 * size cap. Nothing here waits on a clip: the review player falls back to the Plex stream.
 * Requests live in memory; a restart loses them and the next page visit or run asks again.
 * Reference: __docs/reference/core/content-filter-review-page.md (Review clips).
 */
export class ContentFilterClips {
  #store; #rowsOf; #logger; #maxBytes; #now; #ttl; #recheck;
  /** rk -> { windows, full, sources, wantedAt, reason, owner, claimedAt } */
  #queue = new Map();
  /** rk -> when the worker last checked this film (done) */
  #checked = new Map();
  /** `rk/name` -> when the worker could not cut that clip's peaks (no sound, a decode error): not asked again for a while */
  #peaksFailed = new Map();

  /**
   * @param {{ store: import('../ports/IReviewClipStore.mjs').IReviewClipStore, rowsOf: (rk: string) => Promise<object[]>,
   *   logger?: object, maxBytes?: number, now?: () => number, claimTtlMs?: number, recheckMs?: number }} deps
   */
  constructor({ store, rowsOf, logger = console, maxBytes = CLIP_STORE_MAX_BYTES, now = Date.now, claimTtlMs = CLIP_CLAIM_TTL_MS, recheckMs = CLIP_RECHECK_MS }) {
    this.#store = store; this.#rowsOf = rowsOf; this.#logger = logger;
    this.#maxBytes = maxBytes; this.#now = now; this.#ttl = claimTtlMs; this.#recheck = recheckMs;
  }

  /** The film's clips cut from its newest copy, by window, and whether more are on the way. */
  async #current(rk) {
    const files = (await this.#store.list(rk)).map((f) => ({ ...f, ...parseClipFileName(f.name) })).filter((f) => f.source);
    if (!files.length) return { source: null, clips: [], stale: [] };
    // The newest clip names the copy in use; another copy's clips are a replaced file's.
    const source = files.reduce((a, b) => (b.at > a.at ? b : a)).source;
    return { source, clips: files.filter((f) => f.source === source).sort((a, b) => a.start - b.start), stale: files.filter((f) => f.source !== source) };
  }

  async list(ratingKey) {
    const rk = String(ratingKey);
    const { clips } = await this.#current(rk);
    // Pending means clips are still to be cut. A batch of only peaks (or a re-check) leaves every clip in place, so it is not.
    const e = this.#queue.get(rk);
    const pending = (e?.windows.length ?? 0) > 0;
    // Peaks still to be cut: the page looks again soon so the wave appears, without calling the film's clips pending.
    const peaksPending = (e?.peaks?.length ?? 0) > 0;
    return { clips: clips.map(({ name, start, end, bytes, peaks }) => ({ name, start, end, bytes, peaks: !!peaks })), pending, peaksPending };
  }

  /** Has this film asked for clips before (a list to keep up to date)? */
  async known(ratingKey) {
    const rk = String(ratingKey);
    return this.#queue.has(rk) || this.#checked.has(rk) || (await this.#store.list(rk)).length > 0;
  }

  /**
   * Ask for the clips the film's review list lacks. Queued only when a row is not covered, or the
   * film was not checked for a while (the worker then compares the film copy with the clips').
   */
  async want(ratingKey, { reason = 'page' } = {}) {
    const rk = String(ratingKey);
    const rows = (await this.#rowsOf(rk)) || [];
    const { source, clips } = await this.#current(rk);
    const windows = missingWindows(rows, clips);
    const lastCheck = this.#checked.get(rk);
    const due = lastCheck == null || this.#now() - lastCheck > this.#recheck;
    const peaks = clips.filter((c) => !c.peaks && !this.#peaksGivenUp(rk, c.name)).map(({ name, start, end }) => ({ name, start, end }));
    if (!rows.length || (!windows.length && !peaks.length && !due)) return { queued: false, windows: [] };
    const prior = this.#queue.get(rk);
    const entry = { windows, peaks, full: clipWindows(rows), sources: source ? [source] : [], wantedAt: this.#now(), reason,
      // A batch in the worker's hands stays claimed; it will finish and the next want picks up the rest.
      owner: prior?.owner ?? null, claimedAt: prior?.claimedAt ?? null };
    this.#queue.set(rk, entry);
    if (!prior || JSON.stringify(prior.windows) !== JSON.stringify(windows) || prior.peaks.length !== peaks.length) {
      this.#logger.info?.('content-filter.clips.wanted', { ratingKey: rk, reason, windows: windows.length, peaks: peaks.length, seconds: windows.reduce((s, w) => s + w.end - w.start, 0), have: clips.length });
    }
    return { queued: true, windows };
  }

  #peaksGivenUp(rk, name) {
    const at = this.#peaksFailed.get(`${rk}/${name}`);
    if (at == null) return false;
    if (this.#now() - at > this.#recheck) { this.#peaksFailed.delete(`${rk}/${name}`); return false; }
    return true;
  }

  /** The next film to cut for, or null. */
  claim(owner) {
    const now = this.#now();
    for (const [rk, e] of [...this.#queue.entries()].sort((a, b) => a[1].wantedAt - b[1].wantedAt)) {
      if (e.owner && now - e.claimedAt < this.#ttl) continue;
      if (e.owner) this.#logger.warn?.('content-filter.clips.claim-expired', { ratingKey: rk, owner: e.owner });
      e.owner = owner; e.claimedAt = now;
      this.#logger.info?.('content-filter.clips.claimed', { ratingKey: rk, owner, windows: e.windows.length });
      return { ratingKey: rk, windows: e.windows, full: e.full, sources: e.sources, peaks: e.peaks };
    }
    return null;
  }

  #mine(rk, owner) {
    const e = this.#queue.get(rk);
    if (!e || e.owner !== owner) throw Object.assign(new Error('This clip batch is no longer yours'), { status: 409 });
    return e;
  }

  /** Keep one clip the worker cut. A clip of another film copy replaces that film's older clips. */
  async save(ratingKey, { owner, name }, stream) {
    const rk = String(ratingKey);
    this.#mine(rk, owner);
    const parsed = parseClipFileName(name);
    if (!parsed) throw Object.assign(new Error('bad clip name'), { status: 400 });
    const { bytes } = await this.#store.write(rk, name, stream, { maxBytes: CLIP_MAX_BYTES });
    const others = (await this.#store.list(rk)).filter((f) => parseClipFileName(f.name)?.source !== parsed.source);
    for (const f of others) await this.#store.remove(rk, f.name);
    if (others.length) this.#logger.info?.('content-filter.clips.replaced', { ratingKey: rk, source: parsed.source, removed: others.length });
    const evicted = await this.#evict(rk);
    this.#logger.info?.('content-filter.clips.saved', { ratingKey: rk, name, bytes, ...(evicted.length ? { evicted: evicted.length } : {}) });
    return { bytes, evicted: evicted.length };
  }

  /** Keep the waveform peaks the worker made for one stored clip (the claimer only). */
  async savePeaks(ratingKey, { owner, name }, body) {
    const rk = String(ratingKey);
    this.#mine(rk, owner);
    const parsed = parseClipFileName(name);
    if (!parsed) throw Object.assign(new Error('bad clip name'), { status: 400 });
    if (!this.#store.pathOf(rk, name)) throw Object.assign(new Error('no such clip'), { status: 404 });
    const checked = checkPeaks(body, parsed);
    await this.#store.writePeaks(rk, name, JSON.stringify(checked));
    const bins = Math.floor(checked.peaks.length * 3 / 4) - (checked.peaks.match(/=+$/)?.[0].length ?? 0);
    this.#logger.info?.('content-filter.clips.peaks-saved', { ratingKey: rk, name, bins });
    return { ok: true };
  }

  /** The clip's peaks file for serving, or null. */
  async peaksFileOf(ratingKey, name) {
    if (!parseClipFileName(name)) return null;
    return this.#store.peaksPathOf(String(ratingKey), name);
  }

  /** The worker finished this film's batch (some may have failed). */
  done(ratingKey, { owner, cut = 0, failed = 0, error = null, peaksFailed = [] } = {}) {
    const rk = String(ratingKey);
    const e = this.#mine(rk, owner);
    for (const name of peaksFailed) if (parseClipFileName(name)) this.#peaksFailed.set(`${rk}/${name}`, this.#now());
    // Asked again while the worker cut (the list changed): hand the newer windows out again.
    if (e.wantedAt > e.claimedAt) { e.owner = null; e.claimedAt = null; } else this.#queue.delete(rk);
    this.#checked.set(rk, this.#now());
    const log = failed ? 'warn' : 'info';
    this.#logger[log]?.('content-filter.clips.done', { ratingKey: rk, owner, cut, failed, ...(peaksFailed.length ? { peaksFailed: peaksFailed.length } : {}), ...(error ? { error: String(error).slice(0, 300) } : {}) });
    return { ok: true };
  }

  /** The clip's file for serving (marked used), or null. */
  async fileOf(ratingKey, name) {
    if (!parseClipFileName(name)) return null;
    const file = this.#store.pathOf(String(ratingKey), name);
    if (file) await this.#store.touch(String(ratingKey), name);
    return file;
  }

  /** Least recently used clips go until the store fits; never the film just written. */
  async #evict(keepRk) {
    const all = await this.#store.all();
    let total = all.reduce((s, c) => s + c.bytes, 0);
    const removed = [];
    for (const c of all.sort((a, b) => a.at - b.at)) {
      if (total <= this.#maxBytes) break;
      if (c.ratingKey === keepRk) continue;
      await this.#store.remove(c.ratingKey, c.name);
      total -= c.bytes; removed.push(c);
    }
    if (removed.length) this.#logger.info?.('content-filter.clips.evicted', { removed: removed.length, films: [...new Set(removed.map((c) => c.ratingKey))], bytes: total });
    return removed;
  }
}

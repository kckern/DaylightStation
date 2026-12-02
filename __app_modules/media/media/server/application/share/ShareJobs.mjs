/**
 * ShareJobs — the videos shared from the phone that are being fetched or are
 * ready to play. In memory: a share is ephemeral. After an app restart a job
 * can be adopted again from a source that still holds its video (see
 * PlaySharedMedia.status), otherwise it is gone and the screen lets go.
 *
 *   state: downloading -> ready | streaming | failed
 *     ready      the video is fetched; `media` is its opaque resource
 *     streaming  it could not be fetched; it plays from `streamContentId` instead. A DIRECT share
 *                (a source that resolves, never fetches) is born here: `direct: true`, `load`, `mediaKind`
 *   progress: 0..1, real bytes from the fetcher (1 only when ready)
 *
 * Reference: __docs/reference/core/share.md
 */
export const SHARE_JOB_ID = /^s[0-9a-f]{12}$/;

/** `s` and 12 hex digits, from the platform's Web Crypto (no Node import here). */
export function randomShareId() {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(6));
  return `s${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

const KEEP = 30;

export class ShareJobs {
  #jobs = new Map();
  #clock;
  #newId;
  #protected = () => false;

  constructor({ clock = Date.now, newId = randomShareId } = {}) {
    this.#clock = clock;
    this.#newId = newId;
  }

  /** `fn(job) -> boolean`: jobs the trim must not evict (shown on a screen now). */
  setProtector(fn) { if (typeof fn === 'function') this.#protected = fn; }

  /** @returns {object} the new job (a copy) */
  create({ provider, sourceId, target, username = null, sourceUrl = null, inputId = null, origin = null }) {
    const id = this.#newId();
    if (!SHARE_JOB_ID.test(id)) throw new Error('bad share job id');
    const now = this.#clock();
    const job = {
      id, provider, sourceId, sourceUrl, target, username, inputId, origin,
      retries: 0, retriedAs: null, generation: 0, supersededBy: null, held: null, quickstart: false, fileReady: false, fileHeight: null, streamHeight: null, backgroundFetch: null, seenOnScreen: false, playlist: null,
      state: 'downloading', progress: 0, progressAt: now,
      title: null, duration: null, thumbnail: null, channel: null, media: null, streamContentId: null, error: null,
      failure: null, failedStage: null,
      createdAt: now, updatedAt: now,
    };
    this.#jobs.set(id, job);
    this.#trim();
    return { ...job };
  }

  /** A job found again after a restart, already fetched. */
  adopt(id, { provider, title = null, duration = null, media }) {
    if (!SHARE_JOB_ID.test(String(id)) || this.#jobs.has(id)) return this.get(id);
    const now = this.#clock();
    this.#jobs.set(id, {
      id, provider, sourceId: null, sourceUrl: null, target: null, username: null, inputId: null,
      retries: 0, retriedAs: null, generation: 0,
      state: 'ready', progress: 1, progressAt: now, title, duration, thumbnail: null, channel: null, media, streamContentId: null, error: null,
      createdAt: now, updatedAt: now, adopted: true,
    });
    this.#trim();
    return this.get(id);
  }

  get(id) {
    const job = SHARE_JOB_ID.test(String(id ?? '')) ? this.#jobs.get(id) : null;
    return job ? { ...job } : null;
  }

  /** Real progress only moves forward, and never past 0.99 before the file is there. */
  progress(id, fraction) {
    const job = this.#jobs.get(id);
    // A quickstart job streams while its file still downloads in the background: that is progress too.
    if (!job || !(job.state === 'downloading' || (job.state === 'streaming' && job.quickstart && !job.fileReady))) return;
    const f = Math.max(0, Math.min(0.99, Number(fraction) || 0));
    if (f <= job.progress) return;
    job.progress = f;
    job.progressAt = this.#clock();
    job.updatedAt = job.progressAt;
  }

  /**
   * What the source says the video is (title, channel, thumbnail, length), known
   * before the fetch ends. It only fills what is still empty: the fetch's own
   * title and length win, whichever came first.
   */
  preview(id, { title = null, channel = null, thumbnail = null, durationSec = null } = {}) {
    const job = this.#jobs.get(id);
    if (!job) return;
    if (job.title == null && title) job.title = title;
    if (job.channel == null && channel) job.channel = channel;
    if (job.thumbnail == null && thumbnail) job.thumbnail = thumbnail;
    if (job.duration == null && durationSec) job.duration = durationSec;
    job.updatedAt = this.#clock();
  }

  /** The fetch's title and length win over the preview's; a missing one keeps the preview's. */
  ready(id, { media, title = null, duration = null }) {
    const job = this.#jobs.get(id);
    if (!job || job.state !== 'downloading') return;
    Object.assign(job, {
      state: 'ready', progress: 1, media,
      title: title ?? job.title, duration: duration ?? job.duration,
      updatedAt: this.#clock(),
    });
  }

  /**
   * A long video starts from the stream at once while its file keeps downloading.
   * @returns {boolean} whether the job moved
   */
  quickstart(id, streamContentId) {
    const job = this.#jobs.get(id);
    if (!job || job.state !== 'downloading') return false;
    Object.assign(job, { state: 'streaming', quickstart: true, backgroundFetch: 'running', streamContentId, updatedAt: this.#clock() });
    return true;
  }

  /** How the background fetch of a quickstart job ended: 'failed' (it errored) or 'cancelled' (we stopped it). */
  backgroundEnded(id, how) {
    const job = this.#jobs.get(id);
    if (!job?.quickstart || job.fileReady || job.backgroundFetch !== 'running') return;
    job.backgroundFetch = how;
    job.updatedAt = this.#clock();
  }

  /** The screen has been seen playing this share (its session said so): only then may "it moved on" mean anything. */
  seenOnScreen(id) {
    const job = this.#jobs.get(id);
    if (job) job.seenOnScreen = true;
  }

  /** The background file is done: recorded, playback is NOT interrupted (the stream keeps playing). */
  fileReady(id, { media, title = null, duration = null, height = null }) {
    const job = this.#jobs.get(id);
    if (!job || job.state !== 'streaming' || !job.quickstart) return false;
    Object.assign(job, { fileReady: true, backgroundFetch: 'ready', fileHeight: Number.isFinite(height) && height > 0 ? height : null, media, progress: 1, title: title ?? job.title, duration: duration ?? job.duration, updatedAt: this.#clock() });
    return true;
  }

  /** It could not be fetched; it plays from a stream instead. */
  stream(id, streamContentId, reason = null) {
    const job = this.#jobs.get(id);
    if (!job || job.state !== 'downloading') return;
    Object.assign(job, { state: 'streaming', progress: 1, streamContentId, error: reason, updatedAt: this.#clock() });
  }

  /**
   * A DIRECT share: nothing is fetched, the job plays its content id from the start. `load` is how a screen is
   * told to play it (`queue` for a container, `play` for one item); `mediaKind` is 'audio' or 'video'.
   */
  direct(id, { streamContentId, load = 'play', mediaKind = 'video' }) {
    const job = this.#jobs.get(id);
    if (!job || job.state !== 'downloading') return;
    Object.assign(job, { state: 'streaming', progress: 1, direct: true, load, mediaKind, streamContentId, updatedAt: this.#clock() });
  }

  /**
   * @param {{ code?: string, stage?: 'fetch'|'screen'|'play' }} [why] - the machine reason and where it failed
   */
  fail(id, error, { code = 'other', stage = 'fetch' } = {}) {
    const job = this.#jobs.get(id);
    if (!job || job.state === 'failed') return;
    Object.assign(job, {
      state: 'failed', media: null, error: String(error || 'failed').slice(0, 200),
      failure: code, failedStage: stage, updatedAt: this.#clock(),
    });
  }

  /**
   * The screen (or the phone) the job plays on, changed by a retry that reuses the job.
   * `generation` counts real moves, so a load still in flight for an earlier target
   * can tell it is no longer the job's.
   */
  retarget(id, target) {
    const job = this.#jobs.get(id);
    if (!job) return;
    if (job.target !== target) job.generation += 1;
    job.target = target;
    job.updatedAt = this.#clock();
  }

  /** A retry was made of this job (counts toward its cap). */
  noteRetry(id) {
    const job = this.#jobs.get(id);
    if (job) job.retries += 1;
  }

  /** A failed job's retry became this new job: a second retry answers the same one. */
  retriedAs(id, newId) {
    const job = this.#jobs.get(id);
    if (job) job.retriedAs = newId;
  }

  /** The stall clock starts when the fetch does, not when the job was queued. */
  progressClock(id) {
    const job = this.#jobs.get(id);
    if (job) job.progressAt = this.#clock();
  }

  /** Jobs for this video on this screen that are not failed (loading, ready or streaming), newest first. */
  liveVideoOn({ target, provider, sourceId }) {
    return [...this.#jobs.values()].reverse()
      .filter((job) => job.target === target && job.provider === provider && job.sourceId === sourceId && job.state !== 'failed')
      .map((job) => ({ ...job }));
  }

  /** Jobs still downloading on one screen. */
  downloadingOn(target) {
    return [...this.#jobs.values()].filter((j) => j.target === target && j.state === 'downloading').map((j) => ({ ...j }));
  }

  /** Quickstart jobs on one screen whose file is still coming (their stream is what plays). */
  backgroundFetchingOn(target) {
    return [...this.#jobs.values()].filter((j) => j.target === target && j.state === 'streaming' && j.quickstart && !j.fileReady).map((j) => ({ ...j }));
  }

  /** This job is one item of a shared playlist: { id, index, count, title }. */
  inPlaylist(id, playlist) {
    const job = this.#jobs.get(id);
    if (job) job.playlist = playlist;
  }

  /** A newer share took this screen: the job ends, naming its successor. */
  supersede(id, byId) {
    const job = this.#jobs.get(id);
    if (!job || !(job.state === 'downloading' || (job.state === 'streaming' && job.quickstart && !job.fileReady))) return false;
    Object.assign(job, { state: 'failed', media: null, error: 'superseded', failure: 'superseded', failedStage: 'fetch', supersededBy: byId, updatedAt: this.#clock() });
    return true;
  }

  /** The fetch ended after the screen had failed: keep what it fetched for a retarget. */
  hold(id, { media, title = null, duration = null }) {
    const job = this.#jobs.get(id);
    if (job?.state === 'failed' && job.failure === 'screen-unreachable') job.held = { media, title, duration };
  }

  /** A screen failure undone by a retarget: ready with the held file, or downloading again with the running fetch. */
  revive(id) {
    const job = this.#jobs.get(id);
    if (!job || job.state !== 'failed' || job.failure !== 'screen-unreachable') return null;
    const now = this.#clock();
    Object.assign(job, { error: null, failure: null, failedStage: null, progressAt: now, updatedAt: now });
    if (job.held) {
      Object.assign(job, { state: 'ready', progress: 1, media: job.held.media, title: job.held.title ?? job.title, duration: job.held.duration ?? job.duration, held: null });
    } else {
      job.state = 'downloading';
    }
    return { ...job };
  }

  /** Jobs of one person still downloading. */
  liveFor(username) {
    if (!username) return 0;
    return [...this.#jobs.values()].filter((j) => j.username === username && j.state === 'downloading').length;
  }

  /** Jobs still downloading, for the no-progress deadline. */
  downloading() {
    return [...this.#jobs.values()].filter((j) => j.state === 'downloading').map((j) => ({ ...j }));
  }

  /**
   * Over the cap, the oldest failed job goes first, then the oldest finished one, and a
   * downloading job only when nothing else is left: a flood of new jobs never
   * evicts somebody's live share while dead ones are kept.
   */
  #trim() {
    while (this.#jobs.size > KEEP) {
      const entries = [...this.#jobs.values()];
      const free = entries.filter((j) => !this.#protected(j));   // a job shown on a screen is never the one to go
      const pool = free.length ? free : entries;
      const victim = pool.find((j) => j.state === 'failed')
        || pool.find((j) => j.state === 'ready' || j.state === 'streaming')
        || pool[0];
      this.#jobs.delete(victim.id);
    }
  }
}

export default ShareJobs;

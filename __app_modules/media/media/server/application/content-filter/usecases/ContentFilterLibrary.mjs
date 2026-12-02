/**
 * The Admin library (spec "Build it"): every matched movie with VidAngel tags, plus every title
 * with a household override, plus every EDL from another source (no VidAngel work, so never in the
 * match index), that HAS an EDL (rough VidAngel export or refined; a mapped film with
 * none yet is not listed), each with its stage, its reviewed count and the rail's counts
 * (`rail: { toRefine, toCheck, redo }`). Per-film facts are cached in memory and
 * invalidated when a run settles, an audit lands or the film is written. Plex is asked only which
 * movie keys are live (movie sections, never shows), once per INDEX_TTL_MS: the match index is a
 * snapshot, and a media reorg re-keys titles, so a film can be in the index and gone from Plex
 * (`linked: false`). Plex unreachable means `linked: null`; the list never fails for it. A
 * snapshot past its TTL is served while the next sweep runs, up to STALE_MAX_MS old; `matchOf` always
 * waits for a current one. A failed sweep keeps the last good snapshot and is retried after 30 s.
 *
 * `view: 'active'` leaves out the films nobody has touched (rough, no run, no reviewed count) and
 * the films not matched to Plex, returning only their counts (`meta.deferred`): the Admin opens on
 * the films that need work and fetches the rest when a section asking for them is opened.
 *
 * Each film is also `match: 'verified' | 'unmatched'` (domain/content-filter/plexMatch.mjs
 * filmMatch): verified = its key is a live Plex film whose year is within one of the EDL's. A
 * stale key, a different year, an index entry the matcher left unmatched (several Plex films ...)
 * or a key whose film another entry holds is unmatched, with a one-line reason; the Admin shows
 * those apart and never offers them a run. A runtime more than 5 minutes off is only a warning.
 */
import { filmStage } from '../../../domain/content-filter/filmStage.mjs';
import { filmMatch } from '../../../domain/content-filter/plexMatch.mjs';
import { countReviewed, railCounts } from './ContentFilterReview.mjs';
import { isHouseholdFilm, handPartsOf, householdCertification, HAND_SOURCE } from '../../../domain/content-filter/householdFilm.mjs';
import { pickSubtitleStreams, audioLanguageOf } from '../../../domain/content-filter/subtitleSource.mjs';
import { SUBTITLE_PENDING_STATUSES } from '../../../domain/content-filter/subtitleCues.mjs';

/** Movies a "Start a filter" search lists at most. */
export const PLEX_SEARCH_LIMIT = 20;

/** A rough film nobody has run or reviewed: the Admin's "Not started" (the "Started" test inverted). */
export const isUntouched = (f) => f.stage === 'rough' && !f.reviewed && !f.job;

export const INDEX_TTL_MS = 10 * 60 * 1000;
/** Past this a snapshot is not served while it refreshes: the read waits for the sweep. */
export const STALE_MAX_MS = 60 * 60 * 1000;
const OPEN = new Set(['queued', 'running']);
/** A film with no cue list whose latest run is its subtitles being read (or that read ending badly). */
const pendingSubtitlesRun = (run) => run?.kind === 'subtitles' && SUBTITLE_PENDING_STATUSES.has(run.status);
/** Why a film's subtitles cannot be read (pickSubtitleStreams' reason), as the Admin shows it. */
const PICK_TEXT = Object.freeze({
  'picture-only': 'This film has only picture subtitles; add its parts by hand.',
  none: 'This film has no subtitles in Plex.',
});
// A Plex failure is remembered briefly: a blip must not hide linkage for a whole TTL.
const FAILED_LIVE_TTL_MS = 30 * 1000;

/**
 * What a library card needs to show a run in progress (owner, 2026-11-30: a film processing in the
 * background shows a spinner and its progress): kind, when it started, and each step's status with
 * the refine step's measured count. Only for a queued or running run; a settled one needs none.
 */
function runShape(run) {
  if (run.status !== 'queued' && run.status !== 'running') return {};
  const steps = (run.steps || []).map((st) => {
    const p = st.progress;
    return { name: st.name, status: st.status,
      ...(p ? { progress: { phase: p.phase ?? null, done: p.done ?? 0, total: p.total ?? 0, firstAt: p.firstAt ?? null } } : {}) };
  });
  const startedAt = run.startedAt ?? (run.steps || []).find((st) => st.startedAt)?.startedAt ?? null;
  return { kind: run.kind ?? null, ...(run.stage ? { stage: run.stage } : {}), startedAt, steps };
}

export class ContentFilterLibrary {
  #repo; #jobs; #digestOf; #now; #plex; #logger; #live = null; #liveAt = null; #liveGoodAt = null; #liveP = null; #gen = 0; #index = null; #workAt = new Map(); #indexAt = 0; #facts = new Map();

  constructor({ contentFilterRepository, jobs, digestOf, now = () => Date.now(), plex = null, logger = console }) {
    if (!contentFilterRepository || !jobs || !digestOf) throw new Error('ContentFilterLibrary requires contentFilterRepository, jobs and digestOf');
    this.#repo = contentFilterRepository; this.#jobs = jobs; this.#digestOf = digestOf; this.#now = now; this.#plex = plex; this.#logger = logger;
  }

  /**
   * "Start a filter": Plex movies whose title holds `q` (2+ characters), from the library's own movie
   * snapshot (swept every INDEX_TTL_MS), with whether each already has a cue list.
   */
  async plexMovies({ q = '' } = {}) {
    const needle = String(q || '').trim().toLowerCase();
    if (needle.length < 2) return { movies: [] };
    const live = await this.#liveMovies();
    if (!live) return { movies: [] };
    const hits = [...live.entries()].filter(([, m]) => String(m.title || '').toLowerCase().includes(needle))
      .sort((a, b) => String(a[1].title).localeCompare(String(b[1].title)) || (a[1].year ?? 0) - (b[1].year ?? 0))
      .slice(0, PLEX_SEARCH_LIMIT);
    const movies = [];
    for (const [rk, m] of hits) {
      const hasFilter = !!(await this.#repo.getEdl(rk));
      // Its subtitles are being read (or the read ended without a list): the row links to the film.
      const latest = hasFilter ? null : ((await this.#jobs.record(rk))?.runs || []).at(-1);
      const reading = !hasFilter && pendingSubtitlesRun(latest);
      // How the read stands (queued, running, failed, interrupted): a failed read is not "being read".
      movies.push({ ratingKey: rk, title: m.title, year: m.year, hasFilter, reading, ...(reading ? { readStatus: latest.status } : {}) });
    }
    return { movies };
  }

  /**
   * Start a filter for a Plex movie with no cue list: an empty household cue list
   * (`edl/<rk>.edl.yml`, source household) and an override, so the film can be reviewed and its
   * parts added by hand. 404 when the key is not a live Plex movie, 409 when it already has an EDL.
   */
  async startFilm({ ratingKey, by = null }) {
    const rk = String(ratingKey);
    if (await this.#repo.getEdl(rk)) throw Object.assign(new Error('This film already has a filter.'), { status: 409 });
    const latest = ((await this.#jobs.record(rk))?.runs || []).at(-1);
    // Any open run is refused: a make export writes this film's first cue list too.
    if (latest && OPEN.has(latest.status)) {
      throw Object.assign(new Error(latest.kind === 'subtitles' ? 'Its subtitles are being read. Wait for that, or stop it.'
        : 'A run is open on this film. Wait for it, or stop it.'), { status: 409 });
    }
    const movie = (await this.#liveMovies({ fresh: true }))?.get(rk);
    if (!movie) throw Object.assign(new Error('That is not a film in Plex.'), { status: 404 });
    await this.#repo.saveEdl(rk, { contentId: `plex:${rk}`, title: movie.title ?? null, year: movie.year ?? null, source: HAND_SOURCE,
      sourceRef: { ratingKey: rk }, runtimeUnalteredSec: movie.runtimeSec ?? null, precision: 'ms', cues: [] });
    // An override at the key makes it household data (contentfilter map keeps those keys).
    if (!(await this.#repo.getOverride(rk))) await this.#repo.saveOverride(rk, { contentId: `plex:${rk}` });
    if (this.#index && !this.#index.has(rk)) this.#index.set(rk, { kind: 'edl', title: movie.title ?? null });
    this.#facts.delete(rk);
    this.#logger.info?.('content-filter.film.started', { ratingKey: rk, title: movie.title ?? null, year: movie.year ?? null, by });
    return { ratingKey: rk, title: movie.title ?? null, year: movie.year ?? null };
  }

  /**
   * Start a filter from a film's text subtitles: a `subtitles` run (the filter worker reads them and
   * writes the film's first cue list). Refused (409) when the film has a cue list or a parked one,
   * 404 when it is not a live Plex movie, 409 when it has no text subtitles or a run is open. The
   * film is listed from the moment the run is queued.
   */
  async startFromSubtitles({ ratingKey, by = null }) {
    const rk = String(ratingKey);
    const refuse = (status, message, reason) => {
      this.#logger.info?.('content-filter.subtitles.refused', { ratingKey: rk, reason });
      return Object.assign(new Error(message), { status });
    };
    const parked = typeof this.#repo.getParkedEdl === 'function' ? await this.#repo.getParkedEdl(rk) : null;
    if ((await this.#repo.getEdl(rk)) || parked) throw refuse(409, 'This film already has a filter.', 'has-edl');
    const movie = (await this.#liveMovies({ fresh: true }))?.get(rk);
    if (!movie) throw refuse(404, 'That is not a film in Plex.', 'not-in-plex');
    const { streams, reason } = await this.#subtitleStreams(rk);
    if (!streams.length) throw refuse(409, PICK_TEXT[reason] || PICK_TEXT.none, reason || 'none');
    const streamIds = streams.map((st) => Number(st.id));
    let run;
    try {
      run = await this.#jobs.enqueue({ ratingKey: rk, kind: 'subtitles', subtitle: { streamIds }, by });
    } catch (e) {
      if (e?.status === 409) this.#logger.info?.('content-filter.subtitles.refused', { ratingKey: rk, reason: 'open-run' });
      throw e;
    }
    if (this.#index && !this.#index.has(rk)) this.#index.set(rk, { kind: 'subtitles', title: movie.title ?? null });
    this.#facts.delete(rk);
    this.#logger.info?.('content-filter.subtitles.queued', { ratingKey: rk, streams: streamIds, by });
    return { ratingKey: rk, title: movie.title ?? null, year: movie.year ?? null, run };
  }

  /** The film's usable text subtitle streams, best first (Plex metadata; pickSubtitleStreams). */
  async #subtitleStreams(rk) {
    const meta = (await this.#plex.getContainer(`/library/metadata/${rk}`))?.MediaContainer?.Metadata?.[0];
    const part = meta?.Media?.[0]?.Part?.[0] || null;
    return pickSubtitleStreams(part, { audioLanguage: audioLanguageOf(part) });
  }

  /** Forget one film's facts (or everything, with no key: the index too). */
  invalidate(ratingKey) {
    if (ratingKey == null) { this.#index = null; this.#live = null; this.#liveAt = null; this.#liveGoodAt = null; this.#liveP = null; this.#gen++; this.#facts.clear(); return; }
    this.#facts.delete(String(ratingKey));
  }

  async #titles() {
    // New matches and overrides appear within INDEX_TTL_MS without a restart.
    if (this.#index && this.#now() - this.#indexAt <= INDEX_TTL_MS) return this.#index;
    const out = new Map();
    const doc = await this.#repo.getMatchIndex();
    const workAt = new Map(); // VidAngel work id -> the key the index verified it at
    for (const [key, m] of Object.entries(doc?.map || {})) {
      const rk = key.replace(/^plex:/, '');
      if (m?.plexType === 'movie' && (m.vidangel?.tagCount ?? 0) > 0 && /^\d+$/.test(rk)) {
        out.set(rk, { kind: 'map', title: m.title ?? null, year: m.year ?? null });
        if (m.vidangel?.id != null) workAt.set(Number(m.vidangel.id), rk);
      }
    }
    for (const [key, u] of Object.entries(doc?.unmatched || {})) {
      const rk = key.replace(/^plex:/, '');
      if (/^\d+$/.test(rk) && !out.has(rk)) out.set(rk, { kind: 'unmatched', title: u?.title ?? null, reason: u?.reason ?? 'not-in-plex', plexYears: u?.plexYears || [] });
    }
    for (const rk of await this.#repo.listOverrides()) if (!out.has(String(rk))) out.set(String(rk), { kind: 'override', title: null });
    // An EDL from another source (VideoSkip, MCF ...) has no VidAngel work, so `map` never indexes
    // it: list it by its key and let the live Plex film decide its match. A VidAngel EDL the index
    // left out (a duplicate of a work it holds at another key) stays out: `map` owns those.
    if (typeof this.#repo.listEdls === 'function') {
      for (const rk of await this.#repo.listEdls()) {
        if (out.has(String(rk))) continue;
        const edl = await this.#repo.getEdl(rk);
        if (edl && edl.sourceRef?.workId == null) out.set(String(rk), { kind: 'edl', title: null });
      }
    }
    // A film started from its subtitles has no cue list yet: listed from its run.
    if (typeof this.#jobs.subtitleFilms === 'function') {
      for (const { ratingKey } of await this.#jobs.subtitleFilms()) if (!out.has(String(ratingKey))) out.set(String(ratingKey), { kind: 'subtitles', title: null });
    }
    this.#index = out;
    this.#workAt = workAt;
    this.#indexAt = this.#now();
    return out;
  }

  /** Map of live Plex movie ratingKey -> { title, year, runtimeSec }, or null when Plex cannot be read. */
  async #liveMovies({ fresh = false } = {}) {
    if (!this.#plex) return null;
    const ttl = this.#live ? INDEX_TTL_MS : FAILED_LIVE_TTL_MS;
    if (this.#liveAt !== null && this.#now() - this.#liveAt <= ttl) return this.#live;
    if (!this.#liveP) {
      const p = this.#sweepLive().finally(() => { if (this.#liveP === p) this.#liveP = null; });
      this.#liveP = p;
    }
    // A good snapshot past its TTL answers now and the sweep lands for the next read: the sweep
    // pulls every movie's metadata (~13 MB, ~2 s) and the library page must not wait on it. Not past
    // STALE_MAX_MS (an idle day must not show the last visit's Plex), and never for a `fresh` read
    // (the run guard and the film page decide on one film's match).
    const servable = this.#live && !fresh && this.#liveGoodAt !== null && this.#now() - this.#liveGoodAt <= STALE_MAX_MS;
    return servable ? this.#live : this.#liveP;
  }

  async #sweepLive() {
    const gen = this.#gen;
    let live = new Map();
    try {
      const sections = (await this.#plex.getLibrarySections())?.MediaContainer?.Directory || [];
      for (const sec of sections.filter((d) => d.type === 'movie')) {
        const items = (await this.#plex.getContainer(`/library/sections/${sec.key}/all`))?.MediaContainer?.Metadata || [];
        for (const it of items) {
          live.set(String(it.ratingKey), { title: it.title ?? null, year: it.year ?? null, runtimeSec: Number.isFinite(it.duration) ? Math.round(it.duration / 1000) : null });
        }
      }
      if (gen === this.#gen) { this.#live = live; this.#liveAt = this.#now(); this.#liveGoodAt = this.#liveAt; }
    } catch {
      live = null;
      // A blip keeps the last good snapshot (a null one would call every film verified) and is
      // retried after FAILED_LIVE_TTL_MS; with no snapshot yet, linkage is unknown (null).
      if (gen === this.#gen) this.#liveAt = this.#now() - (this.#live ? INDEX_TTL_MS - FAILED_LIVE_TTL_MS : 0);
    }
    // A sweep that began before an invalidate() hands its answer to its caller but does not cache it.
    return gen === this.#gen ? this.#live : live;
  }

  async #film(rk, indexTitle, { parkedOk = false } = {}) {
    const cached = this.#facts.get(rk);
    // A run moves through its steps in another process: an active film is re-read every time.
    if (cached && !(cached.job && (cached.job.status === 'queued' || cached.job.status === 'running'))) return cached;
    if (cached) this.#facts.delete(rk);
    const live = await this.#repo.getEdl(rk);
    // A film not matched to Plex whose EDL `map` set aside stays listed from the parked copy (facts only).
    const raw = live ?? (parkedOk && typeof this.#repo.getParkedEdl === 'function' ? await this.#repo.getParkedEdl(rk) : null);
    const refined = live ? await this.#repo.getRefinedEdl(live) : null;
    const record = await this.#jobs.record(rk);
    const audit = record?.audit || null;
    const run = (record?.runs || []).at(-1) || null;
    const failedStep = run && (run.status === 'failed' || run.status === 'interrupted') ? run.steps?.find((s) => s.name === run.step) : null;
    // A film started from scratch: its parts are hand-added, its level comes from them (householdFilm.mjs).
    const household = !refined && isHouseholdFilm(live);
    const override = (refined && audit) || household ? await this.#repo.getOverride(rk) : null;
    const counts = audit ? countReviewed(audit.rows || [], override?.review || {}) : null;
    // What the film page's rail counts, so a card can say the same next step ("15 to refine").
    const rail = audit ? railCounts(audit.rows || [], override?.review || {}) : null;
    const facts = {
      ratingKey: rk,
      title: indexTitle ?? raw?.title ?? refined?.title ?? null,
      year: refined?.year ?? raw?.year ?? null,
      stage: filmStage({
        hasRefined: !!refined, hasScenesKey: Array.isArray(refined?.scenes), household,
        audit: audit ? { ok: audit.ok, fresh: refined || household ? audit.digest === (await this.#digestOf(rk)) : false } : null,
        certificationLevel: household ? householdCertification(override).level : refined?.certification?.level ?? 'none', job: run,
      }),
      ...(household ? { household: true, parts: handPartsOf(override).length } : {}),
      ...(!raw && !refined && pendingSubtitlesRun(run) ? { pendingSubtitles: true } : {}),
      job: run ? { status: run.status, step: run.step ?? null, error: failedStep?.error ?? null, ...runShape(run) } : null,
      reviewed: counts ? { n: counts.reviewed, m: counts.total } : null,
      rail,
      // The exported EDL's VidAngel facts, for the Plex match (not shown as such).
      hasEdl: !!raw || !!refined,
      edl: raw ? { year: Number.isFinite(raw.year) ? raw.year : null, runtimeSec: Number.isFinite(raw.runtimeUnalteredSec) ? raw.runtimeUnalteredSec : null, workId: raw.sourceRef?.workId ?? null } : null,
    };
    this.#facts.set(rk, facts);
    return facts;
  }

  async list({ stage = null, q = null, view = null } = {}) {
    const needle = q ? String(q).toLowerCase() : null;
    const activeOnly = view === 'active';
    const deferred = { rough: 0, unmatched: 0 };
    const live = await this.#liveMovies();
    const titles = await this.#titles();
    const films = [];
    let unlinked = 0; let verified = 0; let total = 0;
    for (const [rk, entry] of titles) {
      const f = await this.#entry(rk, entry, live);
      // Only films with a rough (VidAngel) or refined EDL: the rest have nothing to refine yet.
      if (!f.hasEdl && !f.pendingSubtitles) continue;
      total += 1;
      if (f.linked === false) unlinked += 1;
      if (f.match === 'verified') verified += 1;
      if (stage && f.stage !== stage) continue;
      if (needle && !String(f.title || '').toLowerCase().includes(needle)) continue;
      // An unmatched film with a run open stays listed: the page polls on it and says when no worker runs.
      // A film whose subtitles are being read (or failed to be) is work in hand: never deferred.
      if (f.pendingSubtitles) { films.push(f); continue; }
      if (activeOnly && f.match !== 'verified' && !(f.job && (f.job.status === 'queued' || f.job.status === 'running'))) { deferred.unmatched += 1; continue; }
      if (activeOnly && isUntouched(f)) { deferred.rough += 1; continue; }
      films.push(f);
    }
    films.sort((a, b) => String(a.title ?? '').localeCompare(String(b.title ?? '')));
    const indexedAt = typeof this.#repo.getMatchIndexWrittenAt === 'function' ? await this.#repo.getMatchIndexWrittenAt() : null;
    return {
      films, worker: typeof this.#jobs.workerStatus === 'function' ? this.#jobs.workerStatus() : null,
      meta: { indexedAt: indexedAt ?? null, total, unlinked, verified, unmatched: total - verified, ...(activeOnly ? { deferred } : {}) },
    };
  }

  async #entry(rk, entry, live) {
    const { edl, hasEdl, ...base } = await this.#film(rk, entry.title, { parkedOk: entry.kind === 'unmatched' });
    const item = live?.get(rk) ?? null;
    const linked = live ? live.has(rk) : null;
    const held = edl?.workId != null ? this.#workAt.get(Number(edl.workId)) : null;
    const verdict = filmMatch({ edl, live: !!live, plexItem: item, indexEntry: entry, duplicateOf: entry.kind !== 'map' && held && held !== rk ? held : null });
    // A poster only when the key is the film: a year-off key would show another film's poster.
    const thumb = linked && verdict.match === 'verified' ? `/api/v1/proxy/plex/library/metadata/${rk}/thumb?w=120&h=180` : null;
    return { ...base, title: base.title ?? item?.title ?? null, year: base.year ?? item?.year ?? null, linked, thumb, ...verdict, hasEdl };
  }

  /** One film's match verdict, for the review page and the run guard. Unknown keys are "no Plex film". */
  async matchOf(ratingKey) {
    const rk = String(ratingKey);
    const live = await this.#liveMovies({ fresh: true });
    const titles = await this.#titles();
    const f = await this.#entry(rk, titles.get(rk) || { kind: 'none', title: null }, live);
    return { ratingKey: rk, title: f.title, year: f.year, match: f.match, unmatched: f.unmatched, runtimeWarning: f.runtimeWarning };
  }
}

export default ContentFilterLibrary;

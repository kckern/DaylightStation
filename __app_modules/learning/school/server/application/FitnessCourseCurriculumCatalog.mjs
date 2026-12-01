/**
 * Projects School-authored Fitness course configs into the ordinary curriculum
 * catalog port. Source outages use a durable last-known-good projection; a
 * never-compiled course remains unavailable and is reported by name.
 */
import { compileFitnessCourse, FITNESS_COURSE_SCHEMA, revisionFor } from "../domain/fitnessCourse.mjs";

const DEFAULT_TTL_MS = 15_000;

export class FitnessCourseCurriculumCatalog {
  #base; #source; #snapshots; #clock; #ttlMs; #logger;
  #snapshot = null; #loading = null;

  constructor({ baseCatalog, sourceProvider, projectionStore = null,
    clock = () => Date.now(), ttlMs = DEFAULT_TTL_MS, logger = console } = {}) {
    if (!baseCatalog) throw new Error('FitnessCourseCurriculumCatalog requires baseCatalog');
    this.#base = baseCatalog;
    this.#source = sourceProvider;
    this.#snapshots = projectionStore;
    this.#clock = clock;
    this.#ttlMs = ttlMs;
    this.#logger = logger;
  }

  invalidate() { this.#snapshot = null; }

  // null means "cannot tell" (no method, or the walk failed).
  async #baseSignature() {
    try { return (await this.#base.catalogSignature?.()) ?? null; } catch { return null; }
  }

  // The base tree: plain works and units pass through, authored Fitness course
  // configs are kept aside for #project. Stamped with the base signature taken
  // BEFORE the read, so an edit landing during it is seen next time.
  async #readBase(baseSignature) {
    const [baseUnits, baseWorks] = await Promise.all([this.#base.listUnits(), this.#base.listWorks()]);
    return {
      baseSignature,
      authored: (baseWorks.items ?? []).filter((entry) => entry.raw?.schema === FITNESS_COURSE_SCHEMA),
      works: (baseWorks.items ?? []).filter((entry) => entry.raw?.schema !== FITNESS_COURSE_SCHEMA),
      units: [...(baseUnits.items ?? [])],
      errors: [...(baseUnits.errors ?? []), ...(baseWorks.errors ?? [])],
    };
  }

  async #project(base) {
    const works = [...base.works];
    const units = [...base.units];
    const errors = [...base.errors];
    // What this wrapper adds beyond the base files, for catalogSignature: each
    // authored course's projected work + units (titles, durations and
    // courseRevision all come from the Fitness source, which no file
    // signature covers) or the fact that it is unavailable.
    const projected = [];

    for (const entry of base.authored) {
      let projection = null;
      try {
        if (!this.#source?.getPlayableEpisodes) throw new Error('Fitness playable source is unavailable');
        // eslint-disable-next-line no-await-in-loop
        const source = await this.#source.getPlayableEpisodes(String(entry.raw.source?.showId ?? ''));
        const compiled = compileFitnessCourse(entry.raw, source, { subject: entry.subject, work: entry.work });
        if (compiled.errors.length) throw new Error(compiled.errors.join('; '));
        projection = compiled.projection;
        // eslint-disable-next-line no-await-in-loop
        await this.#snapshots?.put?.(entry.work, projection);
        this.#logger.info?.('school.fitness-course.compiled', {
          work: entry.work, courseRevision: projection.courseRevision, units: projection.units.length,
        });
      } catch (error) {
        // eslint-disable-next-line no-await-in-loop
        const cached = await this.#snapshots?.get?.(entry.work);
        if (cached?.work && Array.isArray(cached.units)) {
          projection = cached;
          this.#logger.warn?.('school.fitness-course.snapshot-used', { work: entry.work, error: error.message });
        } else {
          errors.push(`works/${entry.id}: Fitness course unavailable (${error.message})`);
          this.#logger.warn?.('school.fitness-course.unavailable', { work: entry.work, error: error.message });
        }
      }
      projected.push({ id: entry.id, projection: projection
        ? { courseRevision: projection.courseRevision ?? null, work: projection.work, units: projection.units }
        : null });
      if (!projection) continue;
      works.push({ id: entry.id, subject: entry.subject, work: entry.work, raw: projection.work });
      for (const raw of projection.units) units.push({ id: raw.unitId, raw });
    }
    return {
      at: this.#clock(), base, projectionKey: revisionFor(projected),
      works: { items: works, errors }, units: { items: units, errors },
    };
  }

  #run(produce) {
    if (!this.#loading) {
      this.#loading = produce().then((value) => { this.#snapshot = value; return value; })
        .finally(() => { this.#loading = null; });
    }
    return this.#loading;
  }

  #fresh(snapshot) { return Boolean(snapshot) && this.#clock() - snapshot.at < this.#ttlMs; }

  async #current() {
    if (this.#fresh(this.#snapshot)) return this.#snapshot;
    return this.#run(async () => this.#project(await this.#readBase(await this.#baseSignature())));
  }

  /**
   * The base catalog's file signature combined with a fingerprint of what this
   * wrapper projects on top of it, so CurriculumAccess can reuse its validated
   * snapshot through this wrapper (2026-12-01 cold-read work, Task 4).
   *
   * A forwarded base signature alone would hide a new or retitled episode for
   * as long as no School file changed, because the projected units come from
   * the Fitness source. So signing keeps this wrapper's own projection current:
   * - base changed (or nothing loaded yet): a full load, as before;
   * - base unchanged, projection older than the TTL: re-project only the
   *   authored courses from the base items already held (the Fitness source
   *   read + compile — what every TTL paid before — but no YAML re-list);
   * - base unchanged, projection fresh: nothing.
   * null whenever the base cannot sign: the caller then reloads, as before.
   * @returns {Promise<string|null>}
   */
  async catalogSignature() {
    const baseSignature = await this.#baseSignature();
    if (baseSignature === null) return null;
    let snapshot = this.#snapshot;
    if (this.#loading) {
      snapshot = await this.#loading;
    } else if (!snapshot || snapshot.base.baseSignature !== baseSignature) {
      snapshot = await this.#run(async () => this.#project(await this.#readBase(baseSignature)));
    } else if (!this.#fresh(snapshot)) {
      const { base } = snapshot;
      snapshot = await this.#run(() => this.#project(base));
    }
    // Describes the snapshot that will be served, not the walk just taken: a
    // joined load stamped with an older base signature then differs next time.
    if (!snapshot?.base?.baseSignature) return null;
    return `${snapshot.base.baseSignature}|${snapshot.projectionKey}`;
  }

  async listUnits() { return (await this.#current()).units; }
  async listWorks() { return (await this.#current()).works; }
  async getUnit(id) { return (await this.listUnits()).items.find((entry) => entry.id === id)?.raw ?? null; }
  async getWork(id) { return (await this.listWorks()).items.find((entry) => entry.id === id)?.raw ?? null; }
  listDocuments(options) { return this.#base.listDocuments(options); }
  listManifests(options) { return this.#base.listManifests(options); }
  getDocument(id) { return this.#base.getDocument(id); }
  getManifest(id) { return this.#base.getManifest(id); }
  getCoursePoster(id) { return this.#base.getCoursePoster?.(id) ?? null; }
  // BOTH arguments. A program whose artwork belongs to one instance of it (the
  // sentence ladder, whose picture is the corpus's) loses it here otherwise.
  getProgramPoster(id, instanceId = null) { return this.#base.getProgramPoster?.(id, instanceId) ?? null; }
}

export default FitnessCourseCurriculumCatalog;


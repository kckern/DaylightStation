/**
 * WarmSchoolDayReads — after a start, read each learner's status-board
 * answers once, one learner and one read at a time, so the day-read index
 * holds them before the Portal asks. The first board refresh after a deploy
 * otherwise paid every learner's cold projection at once (5-9 s, 2026-11-30).
 *
 * It only reads (the same reads the board makes) and never throws: a failed
 * read is logged and the next one runs. It yields to the event loop between
 * reads, so a request that arrives meanwhile is served between them, not after
 * the whole roster.
 */
export class WarmSchoolDayReads {
  #listLearners; #reads; #logger; #yield; #now; #running = null;

  /**
   * @param {object} deps
   * @param {() => Promise<Array<{id: string}>>} deps.listLearners
   * @param {Array<{name: string, read: (learnerId: string) => Promise<unknown>}>} deps.reads
   */
  constructor({
    listLearners, reads = [], logger = console,
    // Composition injects a real event-loop turn; without one the warm-up does not yield.
    yieldTurn = async () => {},
    now = () => Date.now(),
  } = {}) {
    if (typeof listLearners !== 'function') throw new Error('WarmSchoolDayReads requires listLearners');
    this.#listLearners = listLearners;
    this.#reads = reads.filter((entry) => typeof entry?.read === 'function');
    this.#logger = logger;
    this.#yield = yieldTurn;
    this.#now = now;
  }

  /** A run already in progress is joined, not started twice. */
  run() {
    if (!this.#running) {
      this.#running = this.#runOnce().finally(() => { this.#running = null; });
    }
    return this.#running;
  }

  async #runOnce() {
    const startedAt = this.#now();
    let learners = [];
    try {
      learners = (await this.#listLearners()) ?? [];
    } catch (error) {
      this.#logger.warn?.('school.day-read.warm-failed', { stage: 'roster', error: error?.message });
      return { learners: 0, reads: 0, failed: 0 };
    }
    let reads = 0;
    let failed = 0;
    for (const learner of learners) {
      for (const { name, read } of this.#reads) {
        // eslint-disable-next-line no-await-in-loop
        await this.#yield();
        try {
          // eslint-disable-next-line no-await-in-loop
          await read(learner.id);
          reads += 1;
        } catch (error) {
          failed += 1;
          this.#logger.warn?.('school.day-read.warm-failed', { learnerId: learner.id, read: name, error: error?.message });
        }
      }
    }
    this.#logger.info?.('school.day-read.warmed', {
      learners: learners.length, reads, failed, durationMs: this.#now() - startedAt,
    });
    return { learners: learners.length, reads, failed };
  }
}

export default WarmSchoolDayReads;

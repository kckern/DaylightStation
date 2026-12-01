/**
 * SubtitleCuePass: read a film's subtitle lines with Jev and turn them into a rough cue list.
 * ops:docs/superpowers/specs/2026-12-01-content-filter-subtitle-to-cue-pipeline-design.md
 *
 * Two passes over one decision gateway, attributed to `media` / `content-filter-subtitles` in
 * the AI usage ledger (the gateway's own ledger; the worker's rows travel back with its results):
 *  - Word pass (optional): every word-list hit becomes a mute cue. Jev judges the first
 *    `maxWordChecks` of them (SubtitleCueReview); its doubt marks a cue, never removes it.
 *  - Situation pass: one call per stretch of lines, in order, asking per situation group
 *    whether it is present, on which line, and which leaf. A stretch that fails or answers
 *    malformed is retried `retries` times and then recorded as unread, with the reason.
 *
 * One unread stretch never fails the run; more than `maxUnreadShare` of them does, and the pass
 * stops reading the moment that is certain (a Jev outage must not outlast the step timeout).
 * No gateway (or an unconfigured one) fails up front with no calls made.
 */
import { choice, yesNo } from '#apps/common/ports/IDecisionGateway.mjs';
import { SITUATION_GROUPS } from '../../../../../../shared/contracts/content-filter/categories.mjs';
import {
  SUBTITLE_PASS_DEFAULTS, passConfig, stretchesOf, wordCue, situationCue, mergeSituations,
} from '../../domain/content-filter/subtitleCues.mjs';
import { compileWordList, findWordHits } from '../../domain/content-filter/subtitleWords.mjs';
import { SubtitleCueReview } from './SubtitleCueReview.mjs';

export const SUBTITLE_USAGE_TAGS = Object.freeze({ app: 'media', feature: 'content-filter-subtitles' });
const RETRY_DELAY_MS = 2000;
const MAX_RATE_LIMIT_WAIT_MS = 30000;
const NOOP_LOGGER = Object.freeze({ debug() {}, info() {}, warn() {}, error() {} });

const LINE_INSTRUCTIONS = 'Which line shows it most clearly?';
const LEAF_INSTRUCTIONS = 'Which of these describes it best?';

export const NO_MODEL_TEXT = 'No decision model configured: the subtitles cannot be read.';
const unansweredText = (n, m) => `Jev did not answer for ${n} of ${m} stretches; nothing was saved.`;

/** An answer Jev gave that the pass cannot use: retried like a failed call. */
class MalformedAnswer extends Error {
  constructor(message) { super(message); this.name = 'MalformedAnswer'; }
}

const reasonOf = (error) => {
  if (error instanceof MalformedAnswer) return 'malformed';
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError' || /time(d)?\s*out/i.test(String(error?.message))) return 'timeout';
  return 'failed';
};

const lineId = (i) => `l${i}`;

/** The wait before a retry: a rate limit's own `retryAfter` (seconds, capped at 30 s), else 2 s. */
const retryDelayOf = (error) => {
  const after = Number(error?.retryAfter);
  if (error?.status === 429 && Number.isFinite(after) && after >= 0) return Math.min(after * 1000, MAX_RATE_LIMIT_WAIT_MS);
  return RETRY_DELAY_MS;
};

/**
 * Spans of the lines that no answered stretch read, from the failed stretches: overlap lines
 * an answered neighbour covered are trimmed, and touching runs are one span (the first
 * failed stretch's reason).
 */
function unreadSpans(lines, outcomes) {
  const read = new Array(lines.length).fill(false);
  const reasonAt = new Array(lines.length).fill(null);
  for (const { range, ok, reason } of outcomes) {
    for (let i = range.from; i < range.to; i++) {
      if (ok) read[i] = true;
      else reasonAt[i] = reasonAt[i] ?? reason;
    }
  }
  const spans = [];
  let run = null;
  for (let i = 0; i <= lines.length; i++) {
    const unread = i < lines.length && !read[i] && reasonAt[i] != null;
    if (unread && !run) run = { from: i, reason: reasonAt[i] };
    if (!unread && run) {
      const span = lines.slice(run.from, i);
      spans.push({ in: Math.min(...span.map((l) => l.start)), out: Math.max(...span.map((l) => l.end ?? l.start)), reason: run.reason });
      run = null;
    }
  }
  return spans;
}

export class SubtitleCuePass {
  #gateway; #config; #logger; #sleep;

  /**
   * @param {Object} deps
   * @param {Object|null} deps.decisionGateway - IDecisionGateway (Jev); absent or unconfigured = no-model
   * @param {Object} [deps.config] - pass knobs (`passConfig` fills any that are missing)
   * @param {Object} [deps.logger]
   * @param {(ms: number) => Promise<void>} [deps.sleep] - wait before a retry
   */
  constructor({ decisionGateway = null, config = SUBTITLE_PASS_DEFAULTS, logger = NOOP_LOGGER,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
    const usable = decisionGateway && decisionGateway.isConfigured?.() !== false ? decisionGateway : null;
    this.#gateway = usable && typeof usable.scoped === 'function' ? usable.scoped({ ...SUBTITLE_USAGE_TAGS }) : usable;
    this.#config = passConfig(config);
    this.#logger = logger;
    this.#sleep = sleep;
  }

  /**
   * The situation questions for one stretch, whose state is `{ title, lines: [{ id: 'l0', text }, …] }`.
   * A one-line stretch has no line to choose between, so it asks no line question.
   */
  static situationQuestions(stretchLines) {
    const options = Object.fromEntries(stretchLines.map((l, i) => [lineId(i), l.text ?? '']));
    const questions = {};
    for (const g of SITUATION_GROUPS) {
      questions[`${g.key}_present`] = yesNo(g.present);
      if (stretchLines.length > 1) questions[`${g.key}_line`] = choice(`${LINE_INSTRUCTIONS} "It": ${g.present}`, options);
      if (g.leaves) questions[`${g.key}_leaf`] = choice(`${LEAF_INSTRUCTIONS} "It": ${g.present}`, { ...g.leaves });
    }
    return questions;
  }

  /**
   * @param {Object} input
   * @param {string} [input.contentId]
   * @param {string} [input.title]
   * @param {Array<{ start: number, end: number, text: string }>} input.lines - in the subtitle's own case
   * @param {Object} [input.wordList] - a `bad-words.yml` document or its `compileWordList` form
   * @param {boolean} input.wordPass
   * @param {({ done, total }) => void} [input.onProgress] - after each stretch
   */
  async run({ contentId = null, title = null, lines, wordList = null, wordPass = false, onProgress = null }) {
    const startedAt = Date.now();
    const all = Array.isArray(lines) ? lines : [];
    if (!this.#gateway) {
      this.#logger.warn?.('content-filter.subtitles.no-model', { contentId });
      return { cues: [], stretches: { total: 0, read: 0, failed: 0 }, unread: [], model: null, failed: { reason: 'no-model', text: NO_MODEL_TEXT } };
    }
    const ranges = stretchesOf(all, this.#config);
    const stretches = { total: ranges.length, read: 0, failed: 0 };
    const tooManyUnread = () => stretches.total > 0 && stretches.failed / stretches.total > this.#config.maxUnreadShare;

    let model = null;
    const wordCues = [];
    if (wordPass) {
      const words = await this.#wordPass({ contentId, title, lines: all, wordList });
      model = words.model;
      wordCues.push(...words.cues);
    }

    const situationCues = [];
    const outcomes = [];
    for (const range of ranges) {
      const stretchLines = all.slice(range.from, range.to);
      const outcome = await this.#readStretch({ contentId, title, range, stretchLines });
      outcomes.push({ range, ...outcome });
      if (outcome.ok) {
        stretches.read++;
        model = model ?? outcome.model;
        situationCues.push(...outcome.cues);
      } else {
        stretches.failed++;
      }
      try { onProgress?.({ done: stretches.read + stretches.failed, total: stretches.total }); } catch (error) {
        this.#logger.warn?.('content-filter.subtitles.progress-failed', { contentId, error: error.message });
      }
      // The outcome is decided: reading on would only spend calls (and minutes) on a run that fails.
      if (tooManyUnread()) break;
    }

    const unread = unreadSpans(all, outcomes);
    const cues = mergeSituations([...wordCues, ...situationCues], this.#config);
    const situations = cues.filter((c) => c.subtitles?.pass === 'situations').length;
    let failed = null;
    if (tooManyUnread()) {
      failed = { reason: 'unanswered', text: unansweredText(stretches.failed, stretches.total) };
    }
    this.#logger.info?.('content-filter.subtitles.summary', {
      contentId, words: wordCues.length, situations, read: stretches.read, failed: stretches.failed,
      unanswered: !!failed, model, ms: Date.now() - startedAt,
    });
    return { cues: failed ? [] : cues, stretches, unread, model, failed };
  }

  async #wordPass({ contentId, title, lines, wordList }) {
    if (!wordList) throw new Error('the word pass needs a word list');
    const compiled = wordList.byForm instanceof Map ? wordList : compileWordList(wordList);
    const hits = findWordHits(lines, compiled);
    const checked = hits.slice(0, this.#config.maxWordChecks);
    let review = { model: null, items: [] };
    if (checked.length) {
      try {
        review = await new SubtitleCueReview({
          decisionGateway: this.#gateway, timeoutMs: this.#config.timeoutMs,
          minConfidence: this.#config.minConfidence, logger: this.#logger,
        }).review({ contentId, title, lines, hits: checked, groups: compiled.groups });
      } catch (error) {
        // Every word still stands, unjudged.
        this.#logger.warn?.('content-filter.subtitles.words-failed', { contentId, error: error.message });
      }
    }
    // A judgement is used only when its category is `none` or one of the list's own groups:
    // anything else would be spliced into a category path, so the word stays unjudged.
    const known = new Set([...compiled.groups, 'none']);
    const jevOf = new Map((review.items || []).map((item) => {
      if (item.jev && !known.has(item.jev.category)) {
        this.#logger.warn?.('content-filter.subtitles.word-category-unknown', { contentId, cueId: item.cueId, category: String(item.jev.category).slice(0, 40) });
        return [item.cueId, null];
      }
      return [item.cueId, item.jev];
    }));
    const cues = hits.map((hit) => wordCue(hit, lines[hit.lineIndex], jevOf.get(hit.cueId) ?? null,
      { minConfidence: this.#config.minConfidence }));
    if (hits.length > checked.length) {
      this.#logger.info?.('content-filter.subtitles.words-capped', { contentId, hits: hits.length, checked: checked.length });
    }
    return { cues, model: review.model ?? null };
  }

  /** One stretch: up to 1 + `retries` calls. Never throws. */
  async #readStretch({ contentId, title, range, stretchLines }) {
    const questions = SubtitleCuePass.situationQuestions(stretchLines);
    const state = { title: title ?? '', lines: stretchLines.map((l, i) => ({ id: lineId(i), text: l.text ?? '' })) };
    const attempts = 1 + this.#config.retries;
    let lastError = null;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      if (attempt > 1) await this.#sleep(retryDelayOf(lastError));
      try {
        const result = await this.#gateway.evaluate(state, questions, { timeout: this.#config.timeoutMs });
        const cues = this.#cuesOf(result, stretchLines);
        return { ok: true, cues, model: result?.model ?? null };
      } catch (error) {
        lastError = error;
      }
    }
    const reason = reasonOf(lastError);
    this.#logger.warn?.('content-filter.subtitles.batch-failed', {
      contentId, stretch: range.index, from: range.from, to: range.to, attempts, reason, error: lastError?.message ?? null,
    });
    return { ok: false, reason };
  }

  /** Jev's answers for one stretch -> situation cues. Throws MalformedAnswer on an unusable answer. */
  #cuesOf(result, stretchLines) {
    const answers = result?.answers;
    if (!answers || typeof answers !== 'object') throw new MalformedAnswer('no answers');
    const cues = [];
    for (const g of SITUATION_GROUPS) {
      const probability = answers[`${g.key}_present`]?.probability;
      if (!Number.isFinite(probability)) throw new MalformedAnswer(`${g.key}_present has no probability`);
      if (probability < this.#config.minPresent) continue;
      let anchor = 0;
      if (stretchLines.length > 1) {
        const picked = answers[`${g.key}_line`]?.choice;
        anchor = typeof picked === 'string' && /^l\d+$/.test(picked) ? Number(picked.slice(1)) : -1;
        if (!(anchor >= 0 && anchor < stretchLines.length)) throw new MalformedAnswer(`${g.key}_line chose ${picked}`);
      }
      const leaf = g.leaves ? (answers[`${g.key}_leaf`]?.choice ?? null) : null;
      cues.push(situationCue({ group: g.key, leaf, anchor, lines: stretchLines, probability }));
    }
    return cues;
  }
}

export default SubtitleCuePass;

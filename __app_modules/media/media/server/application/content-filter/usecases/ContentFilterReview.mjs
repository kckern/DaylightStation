/**
 * The Admin review of one film (ops:docs/superpowers/specs/2026-11-07-content-filter-admin-workshop-design.md,
 * "Check it"): the latest audit's rows with review marks, hand nudges, word rulings for this
 * film, and the parent sign-off gate. Rows and their spans come from the latest audit
 * (ContentFilterJobs); a mark counts only while its row's span is unchanged.
 */
import { maxHideSec } from '../../../../../../../shared/contracts/content-filter/blurPlaysAs.mjs';
import { unmapTime } from '../../../../../../../shared/contracts/content-filter/syncMap.mjs';
import { filmStatus } from '../../../domain/content-filter/filmStatus.mjs';
import { certify, signOff } from '../../../domain/content-filter/refine/certification.mjs';
import { filmStage } from '../../../domain/content-filter/filmStage.mjs';
import { createTitleQueue } from '../titleQueue.mjs';
import { REVIEW_ROWS_VERSION } from '../../../domain/content-filter/reviewRowsVersion.mjs';
import { HAND_SOURCE, isHouseholdFilm, handPartsOf, householdCertification } from '../../../domain/content-filter/householdFilm.mjs';
import { SUBTITLE_PENDING_STATUSES } from '../../../domain/content-filter/subtitleCues.mjs';

export class ReviewError extends Error {
  constructor(message, status, extra = {}) { super(message); this.name = 'ReviewError'; this.status = status; Object.assign(this, extra); }
}

export const MAX_NUDGE_SEC = 30;
const SPAN_EPS = 0.0011; // ±1 ms
const ROW_ID = /^(cue|scene|subject):[A-Za-z0-9_-]+$/;
const VERDICTS = new Set(['approve', 'remove', 'ignore', 'redo']);
const REDO_REASONS = new Set(['edges', 'category', 'action', 'timing', 'other']);
const WORD_VALUES = new Set(['off', 'mute', 'bleep']);
const sameSpan = (a, b) => Array.isArray(a) && Array.isArray(b) && Math.abs(a[0] - b[0]) <= SPAN_EPS && Math.abs(a[1] - b[1]) <= SPAN_EPS;
/**
 * A mark holds while its row still sits where the mark was made. With a recorded `change` it also
 * holds when the re-audited row sits where that change put it: audit spans are padded per effect
 * by the player's widenCue (skip 400/250 ms, full-blur 150/250 ms, a hand nudge is padded again),
 * so the row's edges differ from the change's by the pads. Tolerance: 0.5 s when the change set
 * edges, 2 s for an effect-only change; the row's effect must equal the change's when it set one.
 * Change sides are local seconds, like spans. A mark with no change keeps the exact rule.
 */
const EDGE_TOL = 0.5;
const EFFECT_TOL = 2;
function markHolds(m, r) {
  // A part removed by its verdict plays now: its row moves to the raw span, and the mark still holds.
  if ((m.verdict || 'approve') === 'remove' && r.acts === false && r.why === 'removed') return true;
  const span = [r.in, r.out];
  if (sameSpan(m.span, span)) return true;
  const to = m.change?.to;
  if (to == null || !Array.isArray(m.span)) return false;
  const side = typeof to === 'object' ? to : { effect: to };
  if (side.effect != null && side.effect !== 'profile' && r.effect != null && side.effect !== r.effect) return false;
  const edges = side.in != null || side.out != null;
  const tol = edges ? EDGE_TOL : EFFECT_TOL;
  const want = [side.in ?? m.span[0], side.out ?? m.span[1]];
  return Math.abs(want[0] - r.in) <= tol && Math.abs(want[1] - r.out) <= tol;
}
const ms3 = (t) => Math.round(t * 1000) / 1000;

/**
 * Hand-added parts (ops:docs/superpowers/specs/2026-11-30-content-filter-hand-added-parts-design.md):
 * what it is (`kind`: the channel), a category path as the sources spell it, a label, local in/out.
 */
export const PART_KINDS = new Set(['speech', 'visual', 'sound']);
export const PART_EFFECTS = new Set(['mute', 'bleep', 'blur', 'full-blur', 'blackout', 'skip']);
export const MIN_PART_SEC = 0.05;
const CATEGORY = /^[a-z0-9_]+(\/[a-z0-9_'*-]+)*$/i;
const LABEL_MAX = 80;
const MAX_PARTS = 2000;
const today = (clock) => clock().toISOString().slice(0, 10);

/** One field of a part, checked; throws a ReviewError in the words the card shows. */
function checkField(key, v) {
  if (key === 'kind' && !PART_KINDS.has(v)) throw new ReviewError(`Unknown kind of part: ${v}`, 400);
  if (key === 'category' && !(typeof v === 'string' && CATEGORY.test(v.trim()))) {
    throw new ReviewError(String(v ?? '').trim() ? `Not a category: ${v}` : 'Choose a category for this part.', 400);
  }
  if (key === 'label' && !(typeof v === 'string' && v.trim())) throw new ReviewError('Say what this part is (a word or a few words).', 400);
  if (key === 'label' && v.trim().length > LABEL_MAX) throw new ReviewError(`Keep the label under ${LABEL_MAX} characters.`, 400);
  if (key === 'effect' && !PART_EFFECTS.has(v)) throw new ReviewError(`Unknown handling: ${v}`, 400);
}
/** A part's span, local seconds rounded to the ms: at least MIN_PART_SEC long, never before 0. */
function checkSpan(a, b) {
  const i = Number(a); const o = Number(b);
  if (!Number.isFinite(i) || !Number.isFinite(o) || i < 0) throw new ReviewError('That time is outside this copy of the film.', 400);
  if (o - i < MIN_PART_SEC - 1e-9) throw new ReviewError(`A part must be at least ${MIN_PART_SEC} seconds long.`, 400);
  return [ms3(i), ms3(o)];
}

/** Marks that still count against the audit rows: { reviewed, changed } (a moved row's mark is `changed`). */
export function countReviewed(rows = [], marks = {}) {
  // Only the parts the filter acts on need a verdict (a part that plays needs none).
  let reviewed = 0; let changed = 0; let total = 0;
  for (const r of rows) {
    if (r.acts === false) continue;
    total++;
    const m = marks[r.id];
    if (m && markHolds(m, r)) reviewed++; else if (m) changed++;
  }
  return { reviewed, changed, total };
}

/**
 * The counts the film page's rail shows, for the library card (one next step on both pages):
 * `toRefine` filtered parts on rough timing that refine has not tried, `toCheck` filtered parts refine
 * left a reason on (refine-*) that have no verdict and no hand fix, `redo` parts marked redo.
 * Mirrors the Admin's reviewScope.js (triedRefine, needsCheck, isSceneRow).
 */
export function railCounts(rows = [], marks = {}) {
  let toRefine = 0; let toCheck = 0; let redo = 0;
  for (const r of rows) {
    const m = marks[r.id];
    const held = !!m && markHolds(m, r);
    if (held && m.verdict === 'redo') redo++;
    if (r.acts === false) continue;
    const scene = r.kind === 'scenes' && !(r.members || []).length && !String(r.id || '').startsWith('cue:');
    if (scene) continue;
    const tried = (r.unsure || []).some((u) => String(u).startsWith('refine-'));
    if (r.timing === 'rough' && !tried) toRefine++;
    if (tried && !r.handFixed && !held) toCheck++;
  }
  return { toRefine, toCheck, redo };
}

export class ContentFilterReview {
  #repo; #jobs; #digestOf; #logger; #clock; #queue;

  constructor({ contentFilterRepository, jobs, digestOf, logger = console, clock = () => new Date(), titleQueue = createTitleQueue() }) {
    if (!contentFilterRepository || !jobs || !digestOf) throw new Error('ContentFilterReview requires contentFilterRepository, jobs and digestOf');
    this.#repo = contentFilterRepository; this.#jobs = jobs; this.#digestOf = digestOf;
    this.#logger = logger; this.#clock = clock; this.#queue = titleQueue;
  }

  /** `allowRough`: a film with only its source's rough EDL reads too (`refined: null`); its rows come from an audit of the raw EDL. */
  async #film(ratingKey, { allowRough = false } = {}) {
    const raw = await this.#repo.getEdl(ratingKey);
    const refined = raw ? await this.#repo.getRefinedEdl(raw) : null;
    if (!refined && !(allowRough && raw)) throw new ReviewError('This film has no refined filter yet.', 404);
    return { raw, refined, override: (await this.#repo.getOverride(ratingKey)) || { contentId: `plex:${ratingKey}` } };
  }

  /**
   * Local seconds -> integer ms on the source's clock. The fix may reach at most MAX_NUDGE_SEC past
   * the measured part `from` (VidAngel s) on either side; inside it, any trim is fine. (The limit was
   * per edge, which refused trimming a 39 s part to its first 3 s: owner, 2026-11-30.)
   */
  static #toVa(nudge, from, sync) {
    const a = Number(nudge?.in); const b = Number(nudge?.out);
    if (!Number.isFinite(a) || !Number.isFinite(b) || a >= b) throw new ReviewError('The start must be before the end.', 400);
    const va = sync ? [unmapTime(a, sync), unmapTime(b, sync)] : [a, b];
    if (va.some((t) => t == null)) throw new ReviewError('That time is outside this copy of the film.', 400);
    if (va[0] < from.in - MAX_NUDGE_SEC || va[1] > from.out + MAX_NUDGE_SEC) {
      throw new ReviewError(`A hand fix can reach at most ${MAX_NUDGE_SEC} seconds past the measured part.`, 400);
    }
    return { startMs: Math.round(va[0] * 1000), endMs: Math.round(va[1] * 1000) };
  }

  async #nudge({ ratingKey, id, nudge, key }) {
    return this.#queue.run(ratingKey, async () => {
      // A hand part's timing is its own in/out, on this copy's clock (no clock conversion, no reset).
      const stored = key === 'cueOverrides' ? await this.#repo.getOverride(ratingKey) : null;
      const handPart = handPartsOf(stored).find((c) => String(c.id) === String(id));
      if (handPart) return this.#nudgeHandPart(ratingKey, stored, handPart, nudge);
      const { refined, override } = await this.#film(ratingKey);
      const item = key === 'cueOverrides' ? refined.cues?.find((c) => c.id === id) : refined.scenes?.find((s) => s.id === id);
      if (!item) throw new ReviewError(`Unknown ${key === 'cueOverrides' ? 'cue' : 'scene'}: ${id}`, 404);
      const all = { ...(override[key] || {}) };
      const next = { ...(all[id] || {}) };
      if (nudge == null) { delete next.startMs; delete next.endMs; }
      else Object.assign(next, ContentFilterReview.#toVa(nudge, item, override.sync));
      if (Object.keys(next).length) all[id] = next; else delete all[id];
      await this.#repo.saveOverride(ratingKey, { ...override, [key]: all });
      this.#logger.info?.('content-filter.nudge', { ratingKey, [key === 'cueOverrides' ? 'cue' : 'scene']: id, startMs: next.startMs ?? null, endMs: next.endMs ?? null });
      return next;
    });
  }

  async #nudgeHandPart(ratingKey, override, part, nudge) {
    if (nudge == null) throw new ReviewError('A part you added has no measured timing to go back to.', 400);
    const [a, b] = checkSpan(nudge.in, nudge.out);
    const next = { ...part, in: a, out: b };
    await this.#repo.saveOverride(ratingKey, { ...override, addCues: (override.addCues || []).map((c) => (c === part ? next : c)) });
    this.#logger.info?.('content-filter.part.edited', { ratingKey, partId: part.id, in: a, out: b, was: [part.in, part.out] });
    return { in: a, out: b };
  }

  /** Is this a film started from scratch (EDL source household)? */
  async isHouseholdFilm(ratingKey) { return isHouseholdFilm(await this.#repo.getEdl(ratingKey)); }

  /**
   * A film with no cue list whose subtitles are being read, or whose read ended without one
   * (failed, interrupted): `{ job }` for the pending page, else null.
   */
  async pendingSubtitles(ratingKey) {
    if (await this.#repo.getEdl(ratingKey)) return null;
    const run = ((await this.#jobs.record(ratingKey))?.runs || []).at(-1);
    if (run?.kind !== 'subtitles' || !SUBTITLE_PENDING_STATUSES.has(run.status)) return null;
    const failedStep = run.status === 'failed' || run.status === 'interrupted' ? (run.steps || []).find((st) => st.name === run.step) : null;
    return { job: { id: run.id, kind: run.kind, status: run.status, step: run.step ?? null, steps: run.steps || [],
      error: failedStep?.error ?? null, ...(run.worker ? { remote: true } : {}) } };
  }

  /**
   * Add a part by hand: `{ kind, category, label, in, out, effect }` (local seconds). It is saved
   * reviewed (approved by `by`).
   */
  async addPart({ ratingKey, part, by }) {
    const p = part || {};
    for (const k of ['kind', 'category', 'label', 'effect']) checkField(k, p[k]);
    const [a, b] = checkSpan(p.in, p.out);
    return this.#queue.run(ratingKey, async () => {
      const raw = await this.#repo.getEdl(ratingKey);
      if (!raw) throw new ReviewError('This film has no filter yet.', 404);
      const override = (await this.#repo.getOverride(ratingKey)) || { contentId: `plex:${ratingKey}` };
      const addCues = override.addCues || [];
      if (addCues.length >= MAX_PARTS) throw new ReviewError('This film has too many parts added by hand.', 400);
      const taken = new Set(addCues.map((c) => String(c.id)));
      let t = this.#clock().getTime();
      while (taken.has(`hand-${t.toString(36)}`)) t += 1;
      const who = String(by || 'admin');
      const saved = { id: `hand-${t.toString(36)}`, source: HAND_SOURCE, kind: p.kind, category: p.category.trim(), label: p.label.trim(),
        in: a, out: b, precision: 'ms', effect: p.effect, by: who, at: today(this.#clock) };
      const rowId = `cue:${saved.id}`;
      const mark = { by: who, at: this.#clock().toISOString(), span: [a, b], verdict: 'approve' };
      const next = { ...override, contentId: override.contentId || `plex:${ratingKey}`, addCues: [...addCues, saved], review: { ...(override.review || {}), [rowId]: mark } };
      await this.#repo.saveOverride(ratingKey, next);
      this.#logger.info?.('content-filter.part.added', { ratingKey, partId: saved.id, kind: saved.kind, category: saved.category, effect: saved.effect, in: a, out: b, by: who });
      // The page builds the part's row with the player's resolver (browser code, never loaded here:
      // plain Node refuses its extensionless imports, and the backend would not start).
      return { part: saved };
    });
  }

  /** What a hand part is, its category and label (`PUT /:rk/parts/:id`). */
  async editPart({ ratingKey, id, kind, category, label }) {
    const patch = {};
    if (kind !== undefined) { checkField('kind', kind); patch.kind = kind; }
    if (category !== undefined) { checkField('category', category); patch.category = category.trim(); }
    if (label !== undefined) { checkField('label', label); patch.label = label.trim(); }
    return this.#queue.run(ratingKey, async () => {
      const override = await this.#repo.getOverride(ratingKey);
      const part = handPartsOf(override).find((c) => String(c.id) === String(id));
      if (!part) throw new ReviewError(`No part added by hand: ${id}`, 404);
      const next = { ...part, ...patch };
      await this.#repo.saveOverride(ratingKey, { ...override, addCues: override.addCues.map((c) => (c === part ? next : c)) });
      this.#logger.info?.('content-filter.part.edited', { ratingKey, partId: part.id, ...patch });
      return next;
    });
  }

  /** Remove a hand part with its rulings and review mark (`DELETE /:rk/parts/:id`). */
  async removePart({ ratingKey, id }) {
    return this.#queue.run(ratingKey, async () => {
      const override = await this.#repo.getOverride(ratingKey);
      const part = handPartsOf(override).find((c) => String(c.id) === String(id));
      if (!part) throw new ReviewError(`No part added by hand: ${id}`, 404);
      const { addCues: _a, cueOverrides: _c, review: _r, ...rest } = override;
      const addCues = override.addCues.filter((c) => c !== part);
      const cueOverrides = { ...(override.cueOverrides || {}) }; delete cueOverrides[part.id];
      const review = { ...(override.review || {}) }; delete review[`cue:${part.id}`];
      const next = { ...rest, ...(addCues.length ? { addCues } : {}), ...(Object.keys(cueOverrides).length ? { cueOverrides } : {}), ...(Object.keys(review).length ? { review } : {}) };
      await this.#repo.saveOverride(ratingKey, next);
      this.#logger.info?.('content-filter.part.removed', { ratingKey, partId: part.id, kind: part.kind, category: part.category, in: part.in, out: part.out });
      return { removed: part.id };
    });
  }

  nudgeCue({ ratingKey, cueId, nudge }) { return this.#nudge({ ratingKey, id: cueId, nudge, key: 'cueOverrides' }); }

  nudgeScene({ ratingKey, sceneId, nudge }) { return this.#nudge({ ratingKey, id: sceneId, nudge, key: 'sceneOverrides' }); }

  /** This film's ruling for one word (beats its language group): off | mute | bleep, null clears. */
  async setTitleWord({ ratingKey, word, value }) {
    const w = String(word || '').trim().toLowerCase();
    if (!/^[a-z][a-z' *-]{0,30}$/.test(w)) throw new ReviewError(`Not a word: ${word}`, 400);
    if (value !== null && !WORD_VALUES.has(value)) throw new ReviewError(`Unknown word setting: ${value}`, 400);
    return this.#queue.run(ratingKey, async () => {
      const override = (await this.#repo.getOverride(ratingKey)) || { contentId: `plex:${ratingKey}` };
      const patch = { ...(override.profilePatch || {}) };
      const words = { ...(patch.languageWords || {}) };
      if (value === null) delete words[w]; else words[w] = value;
      if (Object.keys(words).length) patch.languageWords = words; else delete patch.languageWords;
      await this.#repo.saveOverride(ratingKey, { ...override, profilePatch: patch });
      this.#logger.info?.('content-filter.word.override', { ratingKey, word: w, value });
      return { word: w, value };
    });
  }

  async #audit(ratingKey) { return (await this.#jobs.record(ratingKey))?.audit || null; }

  /** Cue/scene override ids a row's rulings apply to. */
  static #targets(row, rowId) {
    if (rowId.startsWith('scene:')) return { key: 'sceneOverrides', ids: [rowId.slice(6)] };
    const members = (row?.members || []).map(String);
    return { key: 'cueOverrides', ids: members.length ? members : [rowId.replace(/^(cue|subject):/, '')] };
  }

  /**
   * Put an effect back the way its own setter would: cues (ContentFilterScenes.ruleCue) store
   * `off` as `disabled: true`; scenes (#rule) store `effect: 'off'` and leave `disabled` alone.
   */
  static #restoreEffect(next, effect, key) {
    if (key === 'sceneOverrides') {
      if (effect == null || effect === 'profile') delete next.effect; else next.effect = effect;
      return;
    }
    if (effect == null || effect === 'profile') { delete next.effect; delete next.disabled; }
    else if (effect === 'off') { delete next.effect; next.disabled = true; }
    else { next.effect = effect; delete next.disabled; }
  }

  /** A `change` side is an effect string/null or `{ effect?, in?, out? }` (in/out = local seconds; null clears the nudge). */
  static #side(v) { return v !== null && typeof v === 'object' ? v : { effect: v ?? null }; }

  /**
   * Undo what a verdict applied: re-enable cues it disabled; restore the effect and/or edges a
   * recorded change left behind (edges only for a single-target row — a subject nudges per cue).
   */
  static #revert(override, mark, { refined = null, warn = () => {} } = {}) {
    let out = override;
    const touch = (key, id, fn) => {
      const all = { ...(out[key] || {}) }; const next = { ...(all[id] || {}) };
      fn(next);
      if (Object.keys(next).length) all[id] = next; else delete all[id];
      out = { ...out, [key]: all };
    };
    for (const id of mark.applied?.ids || []) touch(mark.applied.key, id, (n) => { delete n.disabled; });
    if (mark.targets && mark.change && 'from' in mark.change) {
      const f = ContentFilterReview.#side(mark.change.from);
      const { key, ids } = mark.targets;
      for (const id of ids) {
        touch(key, id, (n) => {
          if ('effect' in f) ContentFilterReview.#restoreEffect(n, f.effect, key);
          if ('in' in f || 'out' in f) {
            if (ids.length !== 1) { warn('content-filter.review.undo.edges-skipped', { id, reason: 'multi-member row' }); return; }
            if (f.in == null && f.out == null) { delete n.startMs; delete n.endMs; return; }
            const item = (key === 'cueOverrides' ? refined?.cues : refined?.scenes)?.find((x) => x.id === id);
            if (!item) { warn('content-filter.review.undo.edges-skipped', { id, reason: 'no refined item' }); return; }
            try { Object.assign(n, ContentFilterReview.#toVa({ in: f.in, out: f.out }, item, out.sync)); } catch (e) { warn('content-filter.review.undo.edges-skipped', { id, reason: e.message }); }
          }
        });
      }
    }
    return out;
  }

  /**
   * Record a verdict on one row: approve | remove | ignore | redo (reason: edges|category|action|timing|other).
   * `remove` disables the cue/scene (undo re-enables what this call disabled). `change: { from, to }`
   * records an in-place change the client already applied (effect string, or `{ effect?, in?, out? }`
   * for edges); undo restores `from`. A span that no longer matches the audit row is refused (409).
   * A re-verdict keeps an earlier change and any earlier remove unless the new outcome differs
   * (anything but `remove` re-enables); only an explicit undo (clearVerdict) reverts a change.
   */
  async setVerdict(ratingKey, rowId, { verdict = 'approve', reason, change, span, by, dwellMs, replays, source, deviceId } = {}) {
    const rehearsal = source === 'rehearsal';
    if (rehearsal && (verdict !== 'redo' || reason !== 'timing')) throw new ReviewError('A TV flag is a timing redo.', 400);
    if (!ROW_ID.test(String(rowId))) throw new ReviewError(`Bad row id: ${rowId}`, 400);
    if (!VERDICTS.has(verdict)) throw new ReviewError(`Unknown verdict: ${verdict}`, 400);
    if (reason != null && (verdict !== 'redo' || !REDO_REASONS.has(reason))) throw new ReviewError(`Unknown redo reason: ${reason}`, 400);
    return this.#queue.run(ratingKey, async () => {
      const record = await this.#jobs.record(ratingKey);
      const row = record?.audit?.rows?.find((r) => r.id === rowId);
      if (!row || !sameSpan(span, [row.in, row.out])) throw new ReviewError('This part moved. Reload the list.', 409);
      if (rehearsal) {
        if (row.acts === false) throw new ReviewError('This part plays; there is nothing to redo.', 400);
        const fresh = !!record.audit && record.audit.digest === (await this.#digestOf(ratingKey)) && record.audit.rowsVersion === REVIEW_ROWS_VERSION;
        if (!fresh) throw new ReviewError('The list is being rebuilt.', 409);
        if (['queued', 'running'].includes((record.runs || []).at(-1)?.status)) throw new ReviewError('A refine is running.', 409);
      }
      const { raw, refined, override: stored } = await this.#film(ratingKey);
      if (!refined) throw new ReviewError('This film has no refined filter yet.', 404);
      const override = { ...stored, contentId: stored.contentId || `plex:${ratingKey}` };
      const target = ContentFilterReview.#targets(row, rowId);
      const hasChange = !!change && typeof change === 'object';
      if (verdict === 'remove' || hasChange) {
        const known = new Set(((target.key === 'sceneOverrides' ? refined.scenes : refined.cues) || []).map((x) => String(x.id)));
        const bad = target.ids.find((id) => !known.has(id));
        if (bad) throw new ReviewError(`Unknown ${target.key === 'sceneOverrides' ? 'scene' : 'cue'}: ${bad}`, 404);
      }
      const prior = override.review?.[rowId];
      const mark = { by: String(by || 'admin'), at: this.#clock().toISOString(), span: [ms3(row.in), ms3(row.out)], verdict };
      if (reason) mark.reason = reason;
      let withdrew = null;
      let withdrawnCert = null;
      if (rehearsal) {
        mark.source = 'rehearsal';
        mark.deviceId = deviceId == null ? null : String(deviceId);
        const again = prior?.source === 'rehearsal';
        mark.prior = again ? (prior.prior ?? null) : (prior ?? null);
        if (again && prior.withdrew) { mark.withdrew = prior.withdrew; withdrew = prior.withdrew; }
        if (prior?.applied) mark.applied = prior.applied;
        if (refined.certification?.parent) {
          // Any flag withdraws a parent sign-off still standing, even when an earlier flag's `withdrew` was
          // carried forward (a failed earlier write must heal). Inline, not withdraw(): we are inside the per-film queue.
          const { parent, ...rest } = refined.certification;
          withdrawnCert = { ...rest, level: rest.level === 'parent' ? 'machine' : (rest.level || 'none') };
          if (!withdrew) mark.withdrew = { parent, machineAt: rest.machine?.at ?? null };
        }
      }
      // Certification BEFORE the mark: a failed second write leaves the approval withdrawn with no mark, which
      // is safe (a grown-up re-approves); the other order could leave a flag open on a film that reads Approved.
      if (withdrawnCert) {
        await this.#repo.saveRefinedEdl(raw, { ...refined, certification: withdrawnCert });
        this.#logger.info?.('content-filter.signoff.withdrawn', { ratingKey, by: mark.by, reason: 'rehearsal-flag', rowId, deviceId: mark.deviceId });
      }
      if (hasChange) {
        const S = ContentFilterReview.#side;
        // Per field: the earliest `from` (what to restore) and the latest `to`.
        mark.change = prior?.change && 'from' in prior.change && 'from' in change
          ? { from: { ...S(change.from), ...S(prior.change.from) }, to: { ...S(prior.change.to), ...S(change.to) } }
          : { from: change.from ?? null, to: change.to ?? null };
        mark.targets = target;
      } else if (prior?.change) { mark.change = prior.change; mark.targets = prior.targets; }
      let next = override;
      const priorIds = prior?.applied?.ids || [];
      if (verdict === 'remove') {
        const all = { ...(next[target.key] || {}) }; const applied = [...priorIds];
        for (const id of target.ids) {
          if (all[id]?.disabled) continue;
          all[id] = { ...(all[id] || {}), disabled: true }; applied.push(id);
        }
        next = { ...next, [target.key]: all };
        mark.applied = { key: target.key, ids: applied };
      } else if (priorIds.length && !rehearsal) {
        next = ContentFilterReview.#revert(next, { applied: prior.applied });
      }
      await this.#repo.saveOverride(ratingKey, { ...next, review: { ...(next.review || {}), [rowId]: mark } });
      const entry = {
        at: mark.at, by: mark.by, rowId, kind: row.kind ?? null, category: row.category ?? null, modality: row.modality ?? null,
        effect: row.effect ?? null, span: mark.span, verdict, reason: reason ?? null, change: mark.change ?? null,
        source: source ?? null, deviceId: deviceId == null ? null : String(deviceId),
        dwellMs: Number.isFinite(dwellMs) ? dwellMs : null, replays: Number.isFinite(replays) ? replays : null,
        // machine.stage = the pipeline stage the machine's output had reached (a parent sign-off is a
        // human step, so it reads as `machine`); film.stage = the film's readiness stage now (filmStage).
        machine: { stage: await this.#stage(ratingKey, record, refined, 'machine'), unsure: row.unsure || [], handFixed: !!row.handFixed },
        film: { stage: await this.#stage(ratingKey, record, refined) },
      };
      await this.#repo.appendReviewHistory(ratingKey, entry);
      this.#logger.info?.('content_filter.review.verdict.recorded', { ratingKey, rowId, kind: entry.kind, category: entry.category, verdict, reason: entry.reason, by: mark.by });
      // `reenabled` is a signal to the caller (re-audit), not part of the stored mark.
      return priorIds.length && verdict !== 'remove' && !rehearsal ? { ...mark, reenabled: true } : mark;
    });
  }

  async #stage(ratingKey, record, refined, cap = null) {
    const audit = record?.audit || null;
    const level = refined?.certification?.level ?? 'none';
    return filmStage({
      hasRefined: !!refined, hasScenesKey: Array.isArray(refined?.scenes),
      audit: audit ? { ok: audit.ok, fresh: audit.digest === (await this.#digestOf(ratingKey)) } : null,
      certificationLevel: cap === 'machine' && level === 'parent' ? 'machine' : level, job: null,
    });
  }

  markReviewed({ ratingKey, rowId, span, by }) { return this.setVerdict(ratingKey, rowId, { verdict: 'approve', span, by }); }

  /** Undo: drop the verdict and revert what it applied; appends an `undo` history entry. */
  async clearVerdict({ ratingKey, rowId, by, source }) {
    if (!ROW_ID.test(String(rowId))) throw new ReviewError(`Bad row id: ${rowId}`, 400);
    return this.#queue.run(ratingKey, async () => {
      const override = (await this.#repo.getOverride(ratingKey)) || {};
      const mark = override.review?.[rowId];
      // The remote may only undo its own flag: a mark the workshop has since ruled on is not its to delete.
      if (source === 'rehearsal' && mark?.source !== 'rehearsal') throw new ReviewError('This part was changed in the workshop. Reload the list.', 409);
      const review = { ...(override.review || {}) };
      delete review[rowId];
      let next = { ...override, review };
      let restore = null; // approval restore, run only AFTER the flag is gone
      if (mark?.source === 'rehearsal') {
        // A TV flag only sits on top of the earlier mark: put that back; nothing it applied is reverted.
        if (mark.prior) next = { ...next, review: { ...review, [rowId]: mark.prior } };
        // Approval returns only with the LAST open flag: hand the withdrawal on to another one still open.
        const other = mark.withdrew ? Object.keys(review).find((id) => review[id]?.source === 'rehearsal') : null;
        if (other) next = { ...next, review: { ...next.review, [other]: { ...review[other], withdrew: mark.withdrew } } };
        else if (mark.withdrew) {
          const f = await this.#film(ratingKey).then((x) => x, (e) => { this.#logger.warn?.('content-filter.review.undo.film-load-failed', { ratingKey, rowId, error: e?.message }); return null; });
          const cert = f?.refined?.certification;
          if (cert && !cert.parent && cert.level === 'machine' && mark.withdrew.machineAt != null && cert.machine?.at === mark.withdrew.machineAt) {
            restore = () => this.#repo.saveRefinedEdl(f.raw, { ...f.refined, certification: { ...cert, parent: mark.withdrew.parent, level: 'parent' } });
          }
        }
      } else if (mark) {
        const refined = await this.#film(ratingKey).then((f) => f.refined, () => null);
        next = ContentFilterReview.#revert(next, mark, { refined, warn: (e, d) => this.#logger.warn?.(e, { ratingKey, rowId, ...d }) });
      }
      // Flag first, approval second: if the second write fails the film stays withdrawn (no flag, no
      // approval), never Approved while a flag is still open.
      await this.#repo.saveOverride(ratingKey, next);
      if (restore) await restore();
      if (mark) {
        const who = String(by || 'admin');
        await this.#repo.appendReviewHistory(ratingKey, {
          at: this.#clock().toISOString(), by: who, rowId, verdict: 'undo', undid: mark.verdict || 'approve',
          span: mark.span ?? null, change: mark.change ?? null,
          ...(mark.source === 'rehearsal' ? { source: 'rehearsal' } : {}),
        });
        this.#logger.info?.('content_filter.review.verdict.recorded', { ratingKey, rowId, verdict: 'undo', undid: mark.verdict || 'approve', by: who });
      }
      this.#logger.info?.('content-filter.review.unmarked', { ratingKey, rowId });
    });
  }

  unmarkReviewed(args) { return this.clearVerdict(args); }

  /**
   * Drop marks whose row is gone (after an audit lands). A mark whose row moved stays, so the
   * page can say "N parts changed since you reviewed them"; it does not count until re-marked.
   */
  async pruneMarks(ratingKey) {
    return this.#queue.run(ratingKey, async () => {
      const rows = new Map(((await this.#audit(ratingKey))?.rows || []).map((r) => [r.id, r]));
      const override = await this.#repo.getOverride(ratingKey);
      if (!override?.review) return 0;
      const review = {}; let pruned = 0;
      for (const [id, m] of Object.entries(override.review)) {
        // A remove keeps its mark when its row is gone (a removed subject or scene): undo needs what it applied.
        if (rows.has(id) || m?.verdict === 'remove') review[id] = m; else pruned++;
      }
      if (pruned) {
        await this.#repo.saveOverride(ratingKey, { ...override, review });
        this.#logger.info?.('content-filter.review.pruned', { ratingKey, pruned });
      }
      return pruned;
    });
  }

  async get({ ratingKey }) {
    const { raw, refined, override } = await this.#film(ratingKey, { allowRough: true });
    const record = await this.#jobs.record(ratingKey);
    const audit = record?.audit || null;
    // A list stored in an older row shape is out of date too: opening the film rebuilds it.
    const fresh = !!audit && audit.digest === (await this.#digestOf(ratingKey)) && audit.rowsVersion === REVIEW_ROWS_VERSION;
    // A film started from scratch is certified from its hand parts; its sign-off lives in the override.
    const household = !refined && isHouseholdFilm(raw);
    const handParts = household ? handPartsOf(override).length : 0;
    const cert = refined ? certify(refined, { at: refined.certification?.machine?.at ?? null, cueOverrides: override.cueOverrides || {} })
      : household ? householdCertification(override) : { level: 'none', blocking: null };
    const marks = override.review || {};
    let reviewed = 0; let changed = 0; let redo = 0; let tvFlags = 0;
    // Every part is a row; only the ones the filter acts on (`acts`, absent on older audits) need a
    // verdict before sign-off. A part that plays can still be marked, and a redo on it still counts.
    const rows = (audit?.rows || []).map((r) => {
      const m = marks[r.id];
      const ok = !!m && markHolds(m, r);
      const acts = r.acts !== false;
      if (acts) { if (ok) reviewed++; else if (m) changed++; }
      const verdict = ok ? { verdict: m.verdict || 'approve', ...(m.reason ? { reason: m.reason } : {}), ...(m.change ? { change: m.change } : {}), ...(m.source ? { source: m.source } : {}), ...(m.deviceId ? { deviceId: m.deviceId } : {}), by: m.by, at: m.at } : null;
      if (verdict?.verdict === 'redo') { if (verdict.source === 'rehearsal') tvFlags++; else redo++; }
      // One cue's own bleep loudness (the part menu's "Bleep volume for this cue"); null follows the film.
      const one = r.members?.length === 1 ? r.members[0] : (r.members?.length ? null : (/^cue:/.test(r.id) ? r.id.slice(4) : null));
      const cueLevel = one != null ? override.cueOverrides?.[one]?.bleepLevel : undefined;
      return { ...r, reviewed: ok ? { by: m.by, at: m.at } : null, verdict, bleepLevel: typeof cueLevel === 'number' ? cueLevel : null };
    });
    const total = rows.filter((r) => r.acts !== false).length;
    const timing = { refined: 0, 'safe-window': 0, rough: 0 };
    for (const r of rows) if (r.timing in timing) timing[r.timing]++;
    // An older list (no `acts`/`timing`) can't count parts: no meters until it is rebuilt.
    const parts = audit?.rowsVersion === REVIEW_ROWS_VERSION ? { total: rows.length, acting: total, plays: rows.length - total, timing } : null;
    const auditing = typeof this.#jobs.isAuditing === 'function' && this.#jobs.isAuditing(ratingKey);
    const missing = [];
    if (refined && cert.level === 'none') {
      // Name the words (up to three) so the parent knows which rows to fix.
      const names = cert.blocking.map((id) => rows.find((r) => (r.members || []).includes(id) || r.id === `cue:${id}`)?.label).filter(Boolean);
      const shown = [...new Set(names)].slice(0, 3);
      missing.push(`Not machine-certified: ${cert.blocking.length} mutes do not cover their word${shown.length ? ` (${shown.join(', ')}${cert.blocking.length > shown.length ? ', …' : ''})` : ''}`);
    }
    // Review on rough timing is allowed, but approval needs measured timing (review 2026-11-21: a
    // parent who reviewed every part first met a sign-off card that named nothing).
    // Same words the page shows in its empty state (ReviewPage SUBTITLES_EMPTY) for a film read from its subtitles.
    // A read whose listed words were skipped (another language) never says "nothing to flag".
    const wordsSkipped = raw?.subtitles?.words?.read === false;
    if (household && !handParts) {
      missing.push(!raw?.subtitles ? 'No parts yet: press / at a moment to add one'
        : wordsSkipped ? `Its subtitles were read for situations only (${raw.subtitles.words.why || 'words not read'}). Press / at a moment to add a part.`
          : 'Its subtitles had nothing to flag. Press / at a moment to add a part.');
    }
    else if (!refined && !household) missing.push('Refine the filtered parts first: approval needs their measured timing');
    if (audit && audit.ok === false) missing.push('The final check found a problem');
    if (!fresh) missing.push(auditing ? 'The check is still running' : 'The check is out of date. It runs again when this page is open.');
    const open = total - reviewed - changed;
    if (open > 0) missing.push(`${open} part${open === 1 ? ' has' : 's have'} no verdict`);
    if (changed) missing.push(`${changed} parts changed since you reviewed them`);
    if (tvFlags) missing.unshift(`${tvFlags} part${tvFlags === 1 ? '' : 's'} flagged on TV`);
    if (redo) missing.push(`${redo} part${redo === 1 ? ' waits' : 's wait'} for redo`);
    const run = (record?.runs || []).at(-1) || null;
    const profile = (await this.#repo.getProfile('family')) || {};
    const auditError = record?.auditError || null;
    const status = filmStatus({ rawCueCount: (raw?.cues || []).length, refined, audit: audit ? { fresh } : null, auditRunning: auditing, auditFailed: !!auditError,
      job: run, certificationLevel: refined || household ? cert.level : 'none', rowsOpen: total - reviewed + redo + tvFlags, signOffReady: (!!refined || household) && missing.length === 0,
      household, handParts });   // unreviewed (incl. moved since review) + redo
    return {
      status,
      auditRunning: auditing,
      worker: typeof this.#jobs.workerStatus === 'function' ? this.#jobs.workerStatus() : null,
      ...(auditError ? { auditError } : {}),
      title: raw?.title ?? null,
      hasRefined: !!refined,
      ...(household ? { household: true } : {}),
      // A film started from its subtitles: what was read (the page says when nothing was flagged, and names unread minutes).
      ...(raw?.subtitles ? { subtitles: raw.subtitles } : {}),
      certification: { level: cert.level, ...(cert.blocking ? { blocking: cert.blocking } : {}) },
      audit: audit ? { ok: audit.ok, at: audit.at, fresh, running: auditing, failures: audit.failures || [] } : null,
      wordRulings: override.profilePatch?.languageWords || {},
      bleepLevel: { film: override.profilePatch?.bleepLevel ?? null, profile: profile.bleepLevel ?? null },
      // The hide limit the player applies to an untracked whole-picture blur (the effect menu says so before it is picked).
      maxHideSec: maxHideSec(profile.treatments),
      rows, reviewed, total, redo: redo + tvFlags, tvFlags, copyPart: override.sync?.part ?? null, parts,
      job: run ? { id: run.id, kind: run.kind, status: run.status, step: run.step, steps: run.steps, ...(run.cues ? { cues: run.cues } : {}), ...(run.worker ? { remote: true } : {}) } : null,
      signOff: { ready: (!!refined || household) && missing.length === 0, missing, parent: (household ? override.certification?.parent : refined?.certification?.parent) || null },
    };
  }

  async approve({ ratingKey, by }) {
    return this.#queue.run(ratingKey, async () => {
      const state = await this.get({ ratingKey });
      if (!state.signOff.ready) {
        this.#logger.info?.('content-filter.signoff.refused', { ratingKey, missing: state.signOff.missing });
        throw new ReviewError('Not ready to approve.', 409, { missing: state.signOff.missing });
      }
      const at = this.#clock().toISOString();
      if (isHouseholdFilm(await this.#repo.getEdl(ratingKey))) {
        // A film started from scratch: the sign-off is household data (override.certification).
        const override = (await this.#repo.getOverride(ratingKey)) || { contentId: `plex:${ratingKey}` };
        const next = { ...override, certification: { ...(override.certification || {}), parent: { by: String(by || 'admin'), at } } };
        await this.#repo.saveOverride(ratingKey, next);
        this.#logger.info?.('content-filter.signoff.approved', { ratingKey, by, household: true });
        return householdCertification(next);
      }
      const { raw, refined } = await this.#film(ratingKey);
      const certification = signOff({ certification: { ...refined.certification, level: 'machine' } }, { by: String(by || 'admin'), at });
      await this.#repo.saveRefinedEdl(raw, { ...refined, certification });
      this.#logger.info?.('content-filter.signoff.approved', { ratingKey, by });
      return certification;
    });
  }

  async withdraw({ ratingKey, by }) {
    return this.#queue.run(ratingKey, async () => {
      if (isHouseholdFilm(await this.#repo.getEdl(ratingKey))) {
        const override = (await this.#repo.getOverride(ratingKey)) || { contentId: `plex:${ratingKey}` };
        const { parent: _p, ...kept } = override.certification || {};
        const { certification: _c, ...rest } = override;
        const next = Object.keys(kept).length ? { ...rest, certification: kept } : rest;
        await this.#repo.saveOverride(ratingKey, next);
        this.#logger.info?.('content-filter.signoff.withdrawn', { ratingKey, by, household: true });
        return householdCertification(next);
      }
      const { raw, refined } = await this.#film(ratingKey);
      const { parent: _p, ...rest } = refined.certification || {};
      const certification = { ...rest, level: rest.level === 'parent' ? 'machine' : (rest.level || 'none') };
      await this.#repo.saveRefinedEdl(raw, { ...refined, certification });
      this.#logger.info?.('content-filter.signoff.withdrawn', { ratingKey, by });
      return certification;
    });
  }
}

export default ContentFilterReview;

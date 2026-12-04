/**
 * Content-filter resolver (pure logic, no DOM).
 *
 * The 3-layer cascade (see ops:docs/superpowers/specs/2026-06-30-content-filter-layer-design.md):
 *   L1 base EDL (observation: category/channel/severity/in/out)
 *   L2 profile   (category -> effect + params, theming)
 *   L3 override  (per-title: addCues, cueOverrides, plot cards)
 *
 * resolveEffectiveCues merges the three into a flat list of cues each carrying a
 * concrete `effect` (a name in the effect registry) plus its params. cuesActiveAt
 * reports which cues apply at a time. Keeping these pure makes filtering behavior
 * fully unit-testable; useContentFilter dispatches the effects to the DOM.
 */

// Timing a refine pass measured on this file: no approximate widening.
import { isRefinedEdl } from '../../../../../shared/contracts/content-filter/refinedTimebase.mjs';
import { mapSpan, mapTime, unmapTime, snapToFrames } from '../../../../../shared/contracts/content-filter/syncMap.mjs';
import { cueModality, fitEffectToChannel, isWordLabel } from '../../../../../shared/contracts/content-filter/cueModality.mjs';
import { languageGroupOf, languageWordOf, groupOfTerm } from '../../../../../shared/contracts/content-filter/languageGroups.mjs';
import { convertLongHides } from './longHide.js';
import { hasSighting, isTrackGap } from '../../../../../shared/contracts/content-filter/regionTrack.mjs';
import { getChildLogger } from '../../../../../frontend/src/lib/logging/singleton.js';
import { HIDE_RANK, SCENE_AXES, trustedAxes, sceneEffect } from '../../../../../shared/contracts/content-filter/sceneEffect.mjs';

let _logger;
const logger = () => (_logger ||= getChildLogger({ component: 'content-filter' }));

export const PRECISE = new Set(['ms', 'frame']);
/** The source of a hand-added part (`override.addCues`, server/domain/content-filter/householdFilm.mjs). */
const HAND_SOURCE = 'household';

// `content-filter.effect.adjusted` once per (cue, from, to) per page load: the player and the review
// re-resolve on every refresh and draft, and the same fit is not news the second time (2026-11-23:
// ~150 a minute for one cue).
const adjustedLogged = new Set();
function logEffectAdjusted(payload) {
  const key = `${payload.id}|${payload.from}|${payload.to}`;
  if (adjustedLogged.has(key)) return;
  adjustedLogged.add(key);
  logger().sampled('content-filter.effect.adjusted', payload, { maxPerMinute: 10, aggregate: true });
}
/** Forget which effect fits were logged (tests). */
export function resetEffectAdjustedLog() { adjustedLogged.clear(); }

// R3/R4: a tone is word-sized; tones closer than this merge; a said cue that is
// not a single word is muted up to LINE_MAX_SEC and skipped with a card beyond it.
export const TONE_MAX_SEC = 1.5;
export const TONE_MERGE_GAP_SEC = 0.3;
export const LINE_MAX_SEC = 4;
const AUDIO_EFFECTS = new Set(['mute', 'bleep', 'duck']);

// Overlay effects can be confined to a region track; the rest act on the whole cue.
const REGIONAL = new Set(['blur', 'censor-bar', 'pixelate']);
// Visual overlays: the effects a same-subject group (R6) can merge.
const OVERLAY = new Set(['blur', 'full-blur', 'censor-bar', 'pixelate', 'blackout']);
// How much of the picture an overlay hides: a group plays its strongest member's effect.
const STRENGTH = { blur: 1, pixelate: 2, 'censor-bar': 2, 'full-blur': 3, blackout: 4, skip: 5, 'skip-card': 5 };

// Params we carry from a profile rule / override onto the effective cue.
const PARAM_KEYS = ['sound', 'rect', 'style', 'level', 'text'];

/**
 * Resolve the effect rule for a category using longest-prefix matching.
 * Accepts either `{ effect }` or the legacy `{ action }` shorthand.
 * @returns {{effect: string}|null} rule (with normalized `effect`) or null when off/unmatched.
 */
/** A resolved piece's source cue id: `va123#0@4` / `va123#m0` -> `va123`. */
export const baseId = (id) => String(id).split(/[#@]/)[0];

export function resolveEffect(categoryPath, profile) {
  const rules = profile?.categories || {};
  const segments = String(categoryPath || '').split('/');
  for (let n = segments.length; n >= 1; n--) {
    const rule = rules[segments.slice(0, n).join('/')];
    if (!rule) continue;
    const effect = rule.effect || rule.action;
    if (!effect || effect === 'off') return null;
    return { ...rule, effect };
  }
  return null;
}

const WORD_EFFECTS = new Set(['off', 'mute', 'bleep']);

/** A word-list (SRT) cue: its stamped `effect: mute` is a default, not a ruling. */
export const isWordListCue = (cue) => cue?.source === 'srt';

/**
 * R9: the rule for a language cue. Precedence: per-word exception
 * (`profile.languageWords`, off|mute|bleep) > a rule for a deeper category path >
 * a level-2 rule for the cue's group (`language/<group>` or any alias of it, e.g.
 * `language/language_racial`; the canonical key wins) > the old single `language`
 * rule. Not a language cue: the ordinary longest-prefix rule.
 */
export function resolveLanguageRule(cue, profile) {
  const group = languageGroupOf(cue?.category);
  if (!group) return resolveEffect(cue?.category, profile);
  const words = profile?.languageWords;
  const word = words ? languageWordOf(cue) : null;
  if (word && Object.prototype.hasOwnProperty.call(words, word)) {
    const effect = words[word];
    if (WORD_EFFECTS.has(effect)) return effect === 'off' ? null : { effect };
    logger().sampled('content-filter.language-word.invalid', { word, effect: String(effect) }, { maxPerMinute: 2, aggregate: true });
  }
  const rules = profile?.categories || {};
  const segs = String(cue.category).split('/');
  for (let n = segs.length; n > 2; n--) {
    const key = segs.slice(0, n).join('/');
    if (rules[key]) return resolveEffect(key, profile);
  }
  if (rules[`language/${group}`]) return resolveEffect(`language/${group}`, profile);
  for (const key of Object.keys(rules)) {
    const k = key.split('/');
    if (k.length === 2 && k[0] === 'language' && groupOfTerm(k[1]) === group) return resolveEffect(key, profile);
  }
  return resolveEffect(cue.category, profile);
}

// Built-in widening defaults (ms). Pads absorb driver granularity + safety;
// approxWidthMs is the minimum coverage for a cue whose timing is NOT ms-precise
// (VidAngel second-approx points), so a short/zero-width cue still covers the word.
const WIDEN_DEFAULTS = {
  // srtLineWidthMs is wider than approxWidthMs because a caption-derived word's
  // exact position is uncertain (±~1s within the line) — a narrow window can end
  // just before a late-in-caption word and leak it (the "damn hands" case).
  mute: { padLeadMs: 200, padTrailMs: 150, approxWidthMs: 900, srtLineWidthMs: 1800 },
  bleep: { padLeadMs: 200, padTrailMs: 150, approxWidthMs: 900, srtLineWidthMs: 1800 },
  skip: { padLeadMs: 400, padTrailMs: 250, approxWidthMs: 0, srtLineWidthMs: 0 },
  // Overlay blurs from VidAngel visual point-tags (e.g. "cleavage is shown") are
  // often zero-width — without a min width they never fire (nudity shows unblurred).
  // Blur a few seconds around the flagged moment.
  'full-blur': { padLeadMs: 150, padTrailMs: 250, approxWidthMs: 3000, srtLineWidthMs: 0 },
  'censor-bar': { padLeadMs: 150, padTrailMs: 250, approxWidthMs: 3000, srtLineWidthMs: 0 },
  blackout: { padLeadMs: 150, padTrailMs: 250, approxWidthMs: 3000, srtLineWidthMs: 0 },
  pixelate: { padLeadMs: 150, padTrailMs: 250, approxWidthMs: 3000, srtLineWidthMs: 0 },
};

/**
 * Widen an effective cue's [in,out] by effect-appropriate pads. Cues that are not
 * ms-precise are additionally expanded to a min width (centered) to absorb source
 * timing uncertainty — larger for `srt-line` cues (uncertain word position) than
 * for VidAngel second-approx points. Never returns a negative start.
 */
function widenCue(eff, treatments) {
  // A hand fix hides exactly what the parent marked: never padded (owner, 2026-11-30, as for hand
  // parts: "what you mark is what is hidden"; the pads had put a 0.4 s floor under a mute's span).
  // A hand-added part (`hand`) is hand-fixed from the start: never padded either (ruling 2).
  if (eff.handFixed) { eff.coreIn = eff.in; eff.coreOut = eff.out; return eff; }
  const base = WIDEN_DEFAULTS[eff.effect];
  if (!base) return eff;
  const t = (treatments && treatments[eff.effect]) || {};
  const lead = (t.padLeadMs ?? base.padLeadMs) / 1000;
  const trail = (t.padTrailMs ?? base.padTrailMs) / 1000;
  const approxWidth = (eff.precision === 'srt-line'
    ? (t.srtLineWidthMs ?? base.srtLineWidthMs)
    : (t.approxWidthMs ?? base.approxWidthMs)) / 1000;

  // The part's own edges before the pads: what a hand fix sets (Admin review edits the padded span
  // it shows, and saves these shifted by the drag, so a save never pads an edge twice).
  eff.coreIn = eff.in; eff.coreOut = eff.out;
  let start = eff.in - lead;
  let end = eff.out + trail;
  if (!PRECISE.has(eff.precision) && approxWidth > 0 && end - start < approxWidth) {
    const center = (eff.in + eff.out) / 2;
    start = center - approxWidth / 2 - lead;
    end = center + approxWidth / 2 + trail;
  }
  eff.in = Math.max(0, start);
  eff.out = Math.max(eff.in + 0.001, end);
  return eff;
}

/** A draft's [in, out] for one cue when it is a forward span of finite seconds, else null. */
function draftSpan(drafts, id) {
  const d = drafts?.[id];
  return Array.isArray(d) && Number.isFinite(d[0]) && Number.isFinite(d[1]) && d[1] > d[0] ? d : null;
}

/**
 * The override a saved timing draft would leave (ContentFilterReview's nudge): on a refined EDL a
 * household nudge, `startMs`/`endMs` on the source's clock (the draft unmapped through this copy's
 * sync); otherwise the cue's own local `in`/`out`. Either way the cue becomes one span: the measured
 * segments go, so its pieces are never each given the whole draft (2026-11-23: two identical
 * blackout pieces, #0 and #1, on top of one another). A draft outside this copy changes nothing.
 */
function draftAsNudge(ov, [a, b], { synced, refinedEdl, sync }) {
  if (synced && refinedEdl) {
    const va = sync ? [unmapTime(a, sync), unmapTime(b, sync)] : [a, b];
    if (va.some((t) => t == null)) return ov;
    return { ...ov, startMs: Math.round(va[0] * 1000), endMs: Math.round(va[1] * 1000) };
  }
  const { segments: _s, startMs: _a, endMs: _b, ...rest } = ov;
  return { ...rest, in: a, out: b, precision: 'ms' };
}

/**
 * A "hide picture" piece: black over the span with a title card for its first seconds. The same
 * shape the scene path builds, so the one renderer draws both. `cardSec` defaults to the profile's
 * `treatments.blackout.cardSec`, else the skip-card hold, else 2.5.
 */
export function hidePiece(src, { in: from, out: to }, { text, cardSec, firstPiece } = {}, treatments) {
  const { rect: _r, regions: _g, heavy: _h, ...rest } = src;
  return {
    ...rest,
    effect: 'blackout',
    in: from,
    out: to,
    text: text ?? treatments?.blackout?.text ?? 'Picture hidden.',
    cardSec: cardSec ?? treatments?.blackout?.cardSec ?? treatments?.['skip-card']?.holdSec ?? 2.5,
    firstPiece: firstPiece !== false,
  };
}

function mergeParams(target, ...sources) {
  for (const src of sources) {
    if (!src) continue;
    for (const k of PARAM_KEYS) if (src[k] !== undefined && target[k] === undefined) target[k] = src[k];
  }
  return target;
}

/**
 * Merge L1 EDL + L2 profile + L3 override into effective cues, each with a
 * concrete `effect` + params. Cues resolving to no effect (or disabled) are dropped.
 * @param {{edl: {cues: Array}, profile: Object, override?: Object}} args
 * @returns {Array} effective cues, sorted by start time
 */
/**
 * @param {{edl: {cues: Array}, profile: Object, override?: Object, part?: string|number|null}} args
 *   part: the media part being played. Refined cue times (`cueOverrides[id].refine.part`)
 *   apply only to that part; on another part the cue falls back to the synced coarse time.
 * drafts: unsaved timing from Admin review, `{ cueId: [in, out] }` in local seconds. A drafted cue
 *   resolves exactly as it will once the draft is saved as a nudge (draftAsNudge): one span, no
 *   segments, padded, converted and stacked like any other cue, never laid over its own pieces.
 */
export function resolveEffectiveCues({ edl, profile, override, part = null, stackGuard = true, drafts = null } = {}) {
  const overrides = override?.cueOverrides || {};
  const cardByCue = new Map((override?.cards || []).map((c) => [c.after, c.text]));
  // sync remaps imported (foreign-timed) cues onto this file: t_local = t*scale + offset.
  // Manual addCues are authored in local time, so they are NOT synced.
  const sync = override?.sync;
  // A refined EDL keeps every cue on its source's clock; this copy's sync maps it
  // (one speed, one offset per segment when the cut differs). Its precise cues
  // are only precise on the part the sync was fitted for.
  const refinedEdl = isRefinedEdl(edl);
  const syncFitsPart = !!sync && (sync.part == null || part == null || String(sync.part) === String(part));
  const syncSpan = (a, b) => (sync ? mapSpan(a, b, sync) : [{ in: a, out: b }]);
  let notInCut = 0;
  const base = [
    ...(edl?.cues || []).map((cue) => ({ cue, synced: true })),
    ...(override?.addCues || []).map((cue) => ({ cue, synced: false })),
    // A hand part being drafted in Admin review (not saved yet) plays as it will once saved.
    ...(Array.isArray(drafts?.$add) ? drafts.$add : []).map((cue) => ({ cue, synced: false })),
  ];

  const out = [];
  const groups = new Map();
  for (const { cue, synced } of base) {
    let ov = overrides[cue.id] || {};
    if (ov.disabled) continue;
    if (ov.refine && (refinedEdl || (part != null && ov.refine.part != null && String(ov.refine.part) !== String(part)))) {
      // Timing measured in one file's time: superseded by a refined EDL, or for another edition.
      const { in: _i, out: _o, precision: _p, frameIn: _fi, frameOut: _fo, segments: _s, regions: _r, refine: _rf, ...rest } = ov;
      ov = rest;
    }
    // An unsaved timing draft (Admin review) plays as the nudge saving it would write.
    const draft = draftSpan(drafts, cue.id);
    if (draft) ov = draftAsNudge(ov, draft, { synced, refinedEdl, sync });

    // Effect precedence: override > cue (addCues) > profile rule > cue.type.
    // The cue.type fallback (VidAngel audio=mute/audiovisual=skip) applies ONLY when
    // no profile categories are defined — a profile WITH categories is authoritative
    // (an unmapped category means "don't filter"), so a family profile can e.g. leave
    // credits/alcohol unfiltered without the source default sneaking them back in.
    let rule = null;
    // A word-list cue's stamped mute is a default: its language group and word exceptions decide (R9).
    const wordList = !!languageGroupOf(cue.category) && isWordListCue(cue);
    const explicit = ov.effect || (wordList ? null : cue.effect);
    const hasProfileRules = profile?.categories && Object.keys(profile.categories).length > 0;
    if (explicit) rule = { effect: explicit };
    else rule = resolveLanguageRule(cue, profile)
      || (!hasProfileRules ? (wordList && cue.effect ? { effect: cue.effect } : cue.type ? { effect: cue.type } : null) : null);
    if (!rule) continue;

    // A box that follows something around the frame draws the eye to it: regional blur is for
    // categories the profile marks `regional`, a human ruling, or a profile with no rules at all.
    const regionalOk = !!explicit || !hasProfileRules || rule.regional === true;
    const eff = { ...cue, effect: rule.effect };
    // The parent chose this part's effect (a ruling, not the household settings): longHide.js never
    // turns a ruled whole-frame blur into a hidden picture (owner, 2026-11-30).
    if (ov.effect) eff.ruled = true;
    // A hand-added part (household source, ops:docs/superpowers/specs/2026-11-30-content-filter-hand-
    // added-parts-design.md): its span and handling are the parent's, so it is hand-fixed (never
    // padded), ruled (never turned into a hidden picture) and never re-read as a line (R4 below).
    const handPart = !synced && cue.source === HAND_SOURCE;
    if (handPart) { eff.hand = true; eff.ruled = true; }
    let measured = ov;
    const coarseEdges = (cue.refine?.edges ?? ov.refine?.edges) === 'coarse';
    const handNudge = synced && refinedEdl && Number.isFinite(ov.startMs) && Number.isFinite(ov.endMs);
    if (handNudge) {
      // A household nudge (source clock, ms) replaces the pipeline's span: one span, no
      // segments, mapped through this copy's sync. It is also the pin for a safe-window word.
      const spans = syncSpan(ov.startMs / 1000, ov.endMs / 1000);
      if (!spans.length) { notInCut++; continue; }
      eff.in = spans[0].in; eff.out = spans[spans.length - 1].out;
      eff.precision = syncFitsPart ? 'ms' : 'second-approx';
      eff.handFixed = true;
      delete eff.segments; delete eff.tagIn;
      measured = { regions: cue.regions?.map((k) => ({ ...k, in: sync ? mapTime(k.in, sync) : k.in })).filter((k) => k.in != null) };
    } else if (synced && refinedEdl && PRECISE.has(cue.precision)) {
      if (syncFitsPart) {
        // Precise on the reference clock: map through this copy's sync, snap
        // frame cues to this copy's frame grid. Segments and regions map too.
        const snap = (span) => (cue.precision === 'frame' ? snapToFrames(span, sync?.frames) : span);
        const spans = (cue.segments?.length ? cue.segments : [cue]).flatMap((sg) => syncSpan(sg.in, sg.out)).map(snap);
        if (!spans.length) { notInCut++; continue; }
        eff.in = spans[0].in; eff.out = spans[spans.length - 1].out;
        measured = {
          segments: spans.length > 1 ? spans : undefined,
          regions: cue.regions?.map((k) => ({ ...k, in: sync ? mapTime(k.in, sync) : k.in })).filter((k) => k.in != null),
        };
      } else {
        // No sync fitted for this part: the reference timing does not carry over exactly.
        const [span] = syncSpan(cue.in, cue.out);
        if (!span) { notInCut++; continue; }
        eff.in = span.in; eff.out = span.out; eff.precision = 'second-approx';
        delete eff.segments; delete eff.regions;
      }
      if (typeof ov.nudgeMs === 'number') { eff.in += ov.nudgeMs / 1000; eff.out += ov.nudgeMs / 1000; }
    } else if (ov.in != null || ov.out != null) {
      // Precise per-cue times (e.g. Whisper-snapped) are already LOCAL and ms —
      // use as-is, bypassing sync so they aren't offset a second time.
      if (ov.in != null) eff.in = ov.in;
      if (ov.out != null) eff.out = ov.out;
      eff.precision = ov.precision || 'ms';
    } else if (synced && sync) {
      const spans = syncSpan(cue.in, cue.out);
      // Coarse edges, measured region track (refined EDL): the track still applies over the synced window.
      if (refinedEdl && syncFitsPart && coarseEdges && cue.regions?.length) {
        measured = { regions: cue.regions.map((k) => ({ ...k, in: mapTime(k.in, sync) })).filter((k) => k.in != null) };
      }
      if (!spans.length) { notInCut++; continue; }
      eff.in = spans[0].in;
      eff.out = spans[spans.length - 1].out;
      // optional per-cue manual nudge (ms), applied after the global sync
      if (typeof ov.nudgeMs === 'number') { eff.in += ov.nudgeMs / 1000; eff.out += ov.nudgeMs / 1000; }
    }
    if (handPart) eff.handFixed = true;
    // The effect must fit the cue's channel (said/shown/heard). R2: a shown cue with a usable
    // region track (one sighting at least) gets the regional blur whether it asked for blur or
    // full-blur — a full-blur keeps its radius (`heavy`); an untracked one gets full-blur.
    // Cues with no type or refine kind (hand-added) carry no channel evidence: left as authored.
    const kind = cue.kind ?? cue.refine?.kind ?? ov.refine?.kind;
    const modality = cueModality({ ...cue, ...(kind ? { kind } : {}) });
    const typed = !!(cue.type || kind);
    const fitted = typed ? fitEffectToChannel(eff.effect, modality, { hasRegions: hasSighting(measured?.regions) && regionalOk }) : eff.effect;
    if (!regionalOk && (hasSighting(measured?.regions) || hasSighting(eff.regions))) {
      logger().sampled('content-filter.regional.withheld', { id: cue.id, category: cue.category }, { maxPerMinute: 10, aggregate: true });
      // The track is not followed: the cue plays whole-frame and carries no track.
      delete eff.regions;
      if (measured?.regions) measured = { ...measured, regions: undefined };
    }
    // R6: what this cue asks of its group when the group has a track: blur (audio effects fit to
    // it), full-blur, or a stronger effect as it is. The group decides what becomes regional.
    const groupEffect = !typed ? eff.effect
      : (modality === 'shown' && eff.effect === 'full-blur') ? 'full-blur'
        : fitEffectToChannel(eff.effect, modality, { hasRegions: regionalOk });
    if (fitted !== eff.effect) {
      logEffectAdjusted({ id: cue.id, from: eff.effect, to: fitted, modality, source: explicit ? 'override' : 'profile' });
      if (eff.effect === 'full-blur' && fitted === 'blur') eff.heavy = true;
      eff.effect = fitted;
    }
    // Coarse edges: the track covers only where it was seen, the cue's window is a guess. Hold
    // the track over the whole (padded) window, so the regional blur never hides less time than
    // the full-blur this cue would get untracked; an unsure keyframe inside hides the whole picture.
    if (coarseEdges && measured?.regions?.length && REGIONAL.has(eff.effect)) {
      const w = widenCue({ in: eff.in, out: eff.out, precision: eff.precision, effect: 'full-blur' }, profile?.treatments);
      eff.in = w.in; eff.out = w.out;
      measured = { ...measured, regions: coverTrack(measured.regions, eff.in, eff.out) };
    }
    // Param precedence: override > cue > profile rule.
    mergeParams(eff, ov, cue, rule);
    // A grown-up's bleep loudness for this one cue wins over the film and household level.
    if (typeof ov.bleepLevel === 'number' && Number.isFinite(ov.bleepLevel)) eff.bleepLevel = ov.bleepLevel;
    if (cardByCue.has(cue.id)) eff.card = cardByCue.get(cue.id);
    else if (ov.card?.text) eff.card = ov.card.text;

    // R4: a said cue that is not a single word is a line or an exchange. Up to
    // LINE_MAX_SEC it is muted (never a tone); longer, the scene is skipped behind a card.
    // A word label does not save a cue whose OWN tag span is longer than LINE_MAX_SEC: that is an
    // exchange. The span is the tag's (tagIn/tagOut), else the pre-widening cue span - never a safe window.
    const audioSaid = !handPart && modality === 'said' && (cue.type || kind) && AUDIO_EFFECTS.has(eff.effect);
    const lineSpan = cue.tagIn != null && cue.tagOut != null ? cue.tagOut - cue.tagIn : eff.out - eff.in;
    const isWord = !!(cue.label && isWordLabel(cue.label));
    const wordAsExchange = audioSaid && isWord && lineSpan > LINE_MAX_SEC;
    if (wordAsExchange) {
      eff.wordAsExchange = true;
      logger().sampled('content-filter.word.as-exchange', { id: cue.id, label: cue.label, span: Math.round(lineSpan * 100) / 100 }, { maxPerMinute: 10, aggregate: true });
    }
    const isLine = audioSaid && (!isWord || wordAsExchange);
    if (isLine) {
      const span = lineSpan;
      if (span > LINE_MAX_SEC) {
        eff.effect = 'skip-card';
        eff.line = 'exchange';
        eff.text = eff.card || 'Scene skipped.';
        delete eff.sound;
      } else if (eff.effect === 'bleep') {
        eff.effect = 'mute';
        delete eff.sound;
      }
      if (eff.effect === 'mute') eff.line = 'remark';
    }
    // R3: where a tone would sit in a safe window = the tag's instant (mapped onto this file).
    if (eff.effect === 'bleep' && eff.precision === 'safe-window' && cue.tagIn != null) {
      const mid = (cue.tagIn + (cue.tagOut ?? cue.tagIn)) / 2;
      const t = synced && sync ? mapTime(mid, sync) : mid;
      if (t != null) eff.tagTime = t + (synced && typeof ov.nudgeMs === 'number' ? ov.nudgeMs / 1000 : 0);
    }

    // skip-card is driven by the hook (useContentFilter): on entering [in,out] it
    // seeks to `out`, PAUSES so the seek buffers behind the card, shows the card
    // for `holdSec`, then resumes instantly. Kept as one cue; just attach holdSec
    // + resolved card text here (no skip+title-card expansion).
    // R5: a skip the grown-up gave an approved card plays as a skip-card with that text.
    if (eff.effect === 'skip' && eff.card) eff.effect = 'skip-card';
    if (eff.effect === 'skip-card') {
      eff.holdSec = profile?.treatments?.['skip-card']?.holdSec ?? 2.5;
      eff.text = eff.line ? eff.text : (eff.card || eff.text || 'Scene skipped.');
      out.push(eff);
      continue;
    }

    // Widen (pads + min-width for approx cues) so short/zero-width cues fire and
    // survive driver granularity. Runs after sync so pads are in local time.
    // R6: shown cues of one subject resolve together, after the loop, to a single effect.
    const subject = ov.subject ?? cue.subject;
    if (subject && modality === 'shown' && regionalOk && OVERLAY.has(eff.effect)) {
      if (!groups.has(subject)) groups.set(subject, []);
      groups.get(subject).push({ eff, measured, groupEffect });
      continue;
    }
    // "Hide picture" on one filter: a black picture with a title card, sound untouched. It is
    // never regional and plays whole-frame; only the first piece of a segmented cue carries the card.
    if (eff.effect === 'blackout') {
      const treatments = profile?.treatments;
      const text = eff.card ?? treatments?.blackout?.text ?? 'Picture hidden.';
      expandMeasured(eff, measured).map((p) => widenCue(p, treatments)).forEach((piece, i) => {
        out.push(hidePiece(piece, { in: piece.in, out: piece.out }, { text, firstPiece: i === 0 }, treatments));
      });
      logger().sampled('content-filter.blackout.cue', { id: cue.id, category: cue.category }, { maxPerMinute: 10, aggregate: true });
      continue;
    }
    for (const piece of expandMeasured(eff, measured)) out.push(widenCue(piece, profile?.treatments));
  }
  for (const [subject, members] of groups) {
    // Members are widened one by one inside resolveSubject; the pieces are not widened again.
    for (const piece of resolveSubject(subject, members, profile?.treatments)) out.push(piece);
  }
  // Picture effects never stack: the strongest wins each instant (before scenes take over their own cues).
  // `stackGuard: false` is for the stacked-moments scan only; the player always runs the pass.
  // A long whole-frame blur becomes a carded black picture over the sound; the second pass then
  // drops regional pieces now under it and trims the blackout around any skip. Scenes come last.
  if (stackGuard) {
    resolvePictureStacking(out);
    const long = convertLongHides(out, profile?.treatments);
    if (long.runs > 0) {
      logger().sampled('content-filter.long-hide.converted', long, { maxPerMinute: 10, aggregate: true, level: 'debug' });
      resolvePictureStacking(out);
    }
  }
  const sceneSummary = applyScenes(out, { edl, profile, override, sync, refinedEdl });
  sizeTones(out);
  out.sort((a, b) => a.in - b.in || a.out - b.out);
  Object.defineProperty(out, 'sceneSummary', { value: sceneSummary, enumerable: false });
  // How many cues fall in scenes this copy does not have (for the debug overlay).
  Object.defineProperty(out, 'notInCut', { value: notInCut, enumerable: false });
  Object.defineProperty(out, 'syncSummary', { value: summarizeSync(sync, { refinedEdl, syncFitsPart }), enumerable: false });
  return out;
}

/**
 * Picture precedence: which of two overlapping picture pieces hides more of the frame.
 * The ORDER lives here, one place: skip/skip-card > blackout > whole-frame blur (a `full-blur`,
 * or any overlay with no rect) > regional (censor-bar / pixelate / blur on a rect). It is the
 * scene HIDE_RANK with a rectless overlay lifted to whole-frame (2); STRENGTH breaks ties
 * between effects of one rank (full-blur > rectless blur; pixelate = censor-bar).
 */
const PICTURE = new Set([...OVERLAY, 'skip', 'skip-card']);
/** A piece that hides the whole frame: a `full-blur`, or an overlay with no rect. Regional pieces are not. */
export function isWholeFrame(c) { return !(REGIONAL.has(c.effect) && c.rect); }
const wholeFrame = isWholeFrame;
const pictureRank = (c) => (REGIONAL.has(c.effect) && wholeFrame(c) ? 2 : HIDE_RANK[c.effect]);
const comparePicture = (a, b) => (pictureRank(a) - pictureRank(b)) || ((STRENGTH[a.effect] ?? 0) - (STRENGTH[b.effect] ?? 0));
const STACK_EPS = 1e-6;
const timeOverlap = (a, b) => a.in < b.out - STACK_EPS && b.in < a.out - STACK_EPS;
const SKIPS = new Set(['skip', 'skip-card']);
const isCard = (c) => c.effect === 'skip-card';
/** Same effect over the same area: one thing on screen, so the two are one piece. */
const sameArea = (a, b) => a.effect === b.effect && !isCard(a) && a.effect !== 'skip'
  && (wholeFrame(a) ? wholeFrame(b) : (!wholeFrame(b) && JSON.stringify(a.rect) === JSON.stringify(b.rect)));
/** Two pieces that would be drawn on top of one another (no skip-card pair: the hook owns those). */
function stacked(a, b) {
  if (!timeOverlap(a, b) || (isCard(a) && isCard(b))) return false;
  // A skip inside a scene's blackout is deliberate (a scene keeps the cues that hide more than it does).
  if ((a.effect === 'blackout' && SKIPS.has(b.effect)) || (b.effect === 'blackout' && SKIPS.has(a.effect))) return false;
  if (sameArea(a, b)) return true;
  return Math.max(pictureRank(a), pictureRank(b)) >= 2 && comparePicture(a, b) !== 0;
}

/**
 * Overlapping picture effects never stack: for any instant the strongest effect wins (order at
 * `pictureRank`), same-effect overlaps over the same area become one span, and a weaker piece is
 * trimmed to the time outside every stronger one (dropped when nothing remains). Two regional
 * pieces over different areas do not conflict: they are not on top of one another. Audio effects
 * are never touched. Mutates `out`.
 */
function resolvePictureStacking(out) {
  // A hand-added part (`hand`) is the parent's own span: it is never merged into, or trimmed by,
  // another piece (ruling 2, 2026-11-30: what you mark is what is hidden). A piece from a cue list is
  // trimmed around a hand piece of the same area or a stronger one; under a stronger cue-list piece a
  // hand piece is simply drawn beneath it.
  const hands = out.filter((c) => PICTURE.has(c.effect) && c.hand);
  const picture = out.filter((c) => PICTURE.has(c.effect) && !c.hand);
  if (picture.length + hands.length < 2 || !picture.length) return;
  const rest = out.filter((c) => !PICTURE.has(c.effect));
  const handCovers = (h, c) => timeOverlap(h, c) && (sameArea(h, c) || (stacked(h, c) && comparePicture(h, c) > 0));
  // 1. same effect, same area: union.
  const merged = [];
  const open = [];
  for (const c of [...picture].sort((a, b) => a.in - b.in || a.out - b.out)) {
    const into = open.find((m) => sameArea(m, c) && timeOverlap(m, c));
    if (!into) { const m = { ...c }; open.push(m); merged.push(m); continue; }
    into.out = Math.max(into.out, c.out);
    into.cues = [...new Set([...(into.cues || [baseId(into.id)]), ...(c.cues || [baseId(c.id)])])];
    if (c.heavy) into.heavy = true;
    // Merging must never weaken the effect: the stronger (higher) level wins.
    if (typeof c.level === 'number' && !(typeof into.level === 'number' && into.level >= c.level)) into.level = c.level;
  }
  // 2. weaker trimmed to outside every stronger piece it is stacked under.
  const kept = [];
  for (const c of merged) {
    const over = [...merged.filter((s) => s !== c && stacked(s, c) && comparePicture(s, c) > 0), ...hands.filter((h) => handCovers(h, c))];
    if (!over.length) { kept.push(c); continue; }
    const parts = outsideSpans(c, over);
    if (!parts.length) {
      logger().sampled('content-filter.picture.stack.dropped', { id: c.id, effect: c.effect, under: over.map((s) => s.id) }, { maxPerMinute: 20, aggregate: true, level: 'debug' });
      continue;
    }
    logger().sampled('content-filter.picture.stack.trimmed', { id: c.id, effect: c.effect, under: over.map((s) => s.id), parts: parts.length }, { maxPerMinute: 20, aggregate: true, level: 'debug' });
    kept.push(...parts.map((r, k) => ({ ...c, id: parts.length > 1 || r.in !== c.in || r.out !== c.out ? `${c.id}#s${k}` : c.id, in: r.in, out: r.out, ...(c.firstPiece !== undefined ? { firstPiece: c.firstPiece && k === 0 } : {}) })));
  }
  out.splice(0, out.length, ...rest, ...kept, ...hands);
}

/**
 * Stacked picture effects among resolved cues, one entry per connected group of overlapping
 * pieces (never one per pair): `{ in, out, ids }` with the source cue ids. Empty when the
 * precedence pass did its job. The audit's `picture-overlap` check and the scan both use it.
 */
export function pictureOverlaps(cues) {
  const pieces = (cues || []).filter((c) => PICTURE.has(c.effect));
  const parent = pieces.map((_, i) => i);
  const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  const linked = new Set();
  for (let i = 0; i < pieces.length; i++) {
    for (let j = i + 1; j < pieces.length; j++) {
      if (!stacked(pieces[i], pieces[j])) continue;
      // A hand part under a stronger cue-list piece, or over another hand part, is the parent's choice.
      if (pieces[i].hand || pieces[j].hand) continue;
      parent[find(i)] = find(j); linked.add(i); linked.add(j);
    }
  }
  const groups = new Map();
  for (const i of linked) {
    const g = groups.get(find(i)) || { in: Infinity, out: -Infinity, ids: new Set() };
    g.in = Math.min(g.in, pieces[i].in); g.out = Math.max(g.out, pieces[i].out);
    for (const id of (pieces[i].cues?.length ? pieces[i].cues : [baseId(pieces[i].id)])) g.ids.add(id);
    groups.set(find(i), g);
  }
  return [...groups.values()].map((g) => ({ in: g.in, out: g.out, ids: [...g.ids] })).sort((a, b) => a.in - b.in);
}

/**
 * R6: `shown` cues sharing a subject are one thing on screen: one effect over the union of their
 * spans (segments merged), each member first widened as it would be alone (its own effect's pads
 * and minimum width), so the group never hides less time than any member would untracked.
 *
 * With a usable track (the best-tracked member's, most keyframes; at least one sighting) blur and
 * full-blur are one regional blur along it (R2) — `heavy` (full-blur radius) when any member asked
 * for full-blur; a censor-bar/pixelate member outranks them and follows the track; blackout and
 * skips outrank all. Without a track every member counts as the effect it would play alone (an
 * untracked blur is a full-blur) and the strongest wins (blackout > full-blur > censor-bar/pixelate).
 * An authored rect stays only with no track and when every member plays the same effect alone.
 * The track is held at either end and its gaps hide the whole picture, so no instant of any
 * member's span is left uncovered. The piece id is the subject id; members' ids go in `cues` so
 * scenes still recognise them.
 */
function resolveSubject(subject, members, treatments) {
  const tracked = members.filter((m) => hasSighting(m.measured?.regions))
    .sort((a, b) => b.measured.regions.length - a.measured.regions.length)[0];
  const want = (m) => (tracked ? (m.groupEffect ?? m.eff.effect) : (m.eff.effect === 'blur' ? 'full-blur' : m.eff.effect));
  // On a track a full-blur becomes a (heavy) regional blur: below an opaque bar or pixelation.
  const rank = (e) => (tracked && e === 'full-blur' ? 1.5 : (STRENGTH[e] ?? 0));
  const leader = [...members].sort((a, b) => rank(want(b)) - rank(want(a)))[0];
  const lead = want(leader);
  const regionalBlur = !!tracked && (lead === 'blur' || lead === 'full-blur');
  const effect = regionalBlur ? 'blur' : (lead === 'blur' ? 'full-blur' : lead);
  const heavy = regionalBlur && members.some((m) => want(m) === 'full-blur' || m.eff.heavy);
  const spans = members.flatMap(({ eff, measured }) => (measured?.segments?.length > 1 ? measured.segments : [{ in: eff.in, out: eff.out }])
    .map((sp) => widenCue({ in: sp.in, out: sp.out, precision: eff.precision, effect: eff.effect }, treatments)))
    .sort((a, b) => a.in - b.in);
  const union = [];
  for (const sp of spans) {
    const last = union[union.length - 1];
    if (last && sp.in <= last.out) last.out = Math.max(last.out, sp.out);
    else union.push({ in: sp.in, out: sp.out });
  }
  const first = union[0].in; const end = union[union.length - 1].out;
  const regions = tracked && REGIONAL.has(effect) ? coverTrack(tracked.measured.regions, first, end) : undefined;
  const base = { ...leader.eff, effect, id: subject, subject, in: first, out: end, cues: members.map((m) => m.eff.id) };
  delete base.segments; delete base.regions; delete base.heavy;
  if (heavy) base.heavy = true;
  // An authored rect (e.g. a censor bar) stays only when there is no track to follow and every
  // member plays that same effect alone — otherwise some member hid more than the rect.
  const keepRect = !regions && REGIONAL.has(effect) && members.every((m) => m.eff.effect === effect);
  if (!keepRect) delete base.rect;
  if (members.some((m) => !PRECISE.has(m.eff.precision))) base.precision = 'second-approx';
  const pieces = expandMeasured(base, { segments: union.length > 1 ? union : undefined, regions });
  // A group that plays blackout (a member asked for it) draws the same card a lone blackout does.
  if (effect !== 'blackout') return pieces;
  const text = members.map((m) => m.eff.card).find(Boolean) ?? treatments?.blackout?.text ?? 'Picture hidden.';
  return pieces.map((p, i) => hidePiece(p, { in: p.in, out: p.out }, { text, firstPiece: i === 0 }, treatments));
}

// A miss this short between two sightings is a keyframe Jev did not see the subject in, not the
// subject leaving: the box spanning both sightings is held over it.
export const BRIDGE_SEC = 1;
// A whole-frame piece this short at a cut (frame snapping) is held under the next box instead.
const SLIVER_SEC = 0.1;
const keyRect = (k) => k.box || cellsRect(k.grid, k.cells);
const spanRect = (a, b) => {
  if (!a || !b) return undefined;
  const x = Math.min(a.x, b.x); const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
};

/**
 * A region track made to cover [from, to] with no uncovered instant. The last keyframe is the
 * track's end marker. Before the first sighting the first box is held back to `from`; after the
 * last sighting the last box is held forward (to `to`, or the marker if later); a gap (empty or
 * unsure keyframe) between two sightings hides the box spanning both when the next sighting comes
 * within BRIDGE_SEC, else the whole picture. A track with no sighting at all is whole-frame throughout.
 */
function coverTrack(regions, from, to) {
  const keys = [...regions].sort((a, b) => a.in - b.in);
  const body = keys.length > 1 ? keys.slice(0, -1) : keys;
  const endAt = Math.max(to, keys.length > 1 ? keys[keys.length - 1].in : to);
  const firstSeen = body.findIndex((k) => !isTrackGap(k));
  if (firstSeen < 0) return [{ in: Math.min(from, body[0].in), whole: true }, { in: endAt, cells: [] }];
  let lastSeen = body.length - 1;
  while (isTrackGap(body[lastSeen])) lastSeen--;
  let prev = firstSeen; let missFrom = null;
  const out = body.map((k, i) => {
    if (!isTrackGap(k)) { prev = i; missFrom = null; return k; }
    if (i < firstSeen) return { ...body[firstSeen], in: k.in };
    if (i > lastSeen) return { ...body[lastSeen], in: k.in };
    missFrom ??= k.in;
    let next = i + 1;
    while (isTrackGap(body[next])) next++;
    const box = body[next].in - missFrom <= BRIDGE_SEC ? spanRect(keyRect(body[prev]), keyRect(body[next])) : undefined;
    return box ? { in: k.in, box, cells: body[next].cells, grid: body[next].grid } : { in: k.in, whole: true };
  });
  if (out[0].in > from) out.unshift({ ...body[firstSeen], in: from });
  out.push({ in: endAt, cells: [] });
  return out;
}

/**
 * R3: a bleep tone is word-sized. Each bleep piece keeps at most TONE_MAX_SEC of
 * tone (centred on the tag instant in a safe window, else on the piece); the rest
 * of its window is muted. Tones less than TONE_MERGE_GAP_SEC apart become one tone,
 * re-capped, with mute filling whatever the tone does not cover. Mutates `out`.
 */
function sizeTones(out) {
  const tones = out.filter((c) => c.effect === 'bleep').sort((a, b) => a.in - b.in);
  if (!tones.length) return;
  const keep = (c) => !(c.effect === 'bleep');
  const rest = out.filter(keep);
  const remainders = [];
  const cap = (c, centre) => {
    const len = c.out - c.in;
    if (len <= TONE_MAX_SEC) return { ...c, words: c.words || 1 };
    const lo = Math.min(Math.max(centre - TONE_MAX_SEC / 2, c.in), c.out - TONE_MAX_SEC);
    const hi = lo + TONE_MAX_SEC;
    const mute = (id, a, b) => remainders.push({ ...c, id, effect: 'mute', in: a, out: b, toneRemainder: true, words: 0, sound: undefined });
    if (lo > c.in) mute(`${c.id}#m0`, c.in, lo);
    if (c.out > hi) mute(`${c.id}#m1`, hi, c.out);
    return { ...c, in: lo, out: hi, words: c.words || 1 };
  };
  const sized = [];
  for (const c of tones) {
    const centre = c.tagTime ?? (c.in + c.out) / 2;
    const t = cap(c, Math.min(Math.max(centre, c.in), c.out));
    const prev = sized[sized.length - 1];
    if (prev && t.in - prev.out < TONE_MERGE_GAP_SEC) {
      // mergedFrom: the tones it stands for (the Admin review counts each as filtered, not playing).
      const merged = { ...prev, id: prev.id, in: Math.min(prev.in, t.in), out: Math.max(prev.out, t.out), words: prev.words + t.words, merged: true,
        mergedFrom: [...(prev.mergedFrom || [prev.id]), ...(t.mergedFrom || [t.id])] };
      delete merged.tagTime;
      // Two tones become one: it sounds at the louder of the two levels.
      const levels = [prev.bleepLevel, t.bleepLevel].filter((v) => typeof v === 'number' && Number.isFinite(v));
      if (levels.length) merged.bleepLevel = Math.max(...levels);
      // The merged tone supersedes both tones' remainders (unique ids, no overlap
      // with the tone); the window takes in their extent so nothing they muted
      // is left uncovered, and mute fills what the merged tone does not cover.
      let wIn = merged.in; let wOut = merged.out;
      for (const id of [`${prev.id}#m0`, `${prev.id}#m1`, `${t.id}#m0`, `${t.id}#m1`]) {
        const i = remainders.findIndex((r) => r.id === id);
        if (i < 0) continue;
        wIn = Math.min(wIn, remainders[i].in); wOut = Math.max(wOut, remainders[i].out);
        remainders.splice(i, 1);
      }
      if (merged.out - merged.in > TONE_MAX_SEC) {
        const mid = (merged.in + merged.out) / 2;
        merged.in = mid - TONE_MAX_SEC / 2; merged.out = mid + TONE_MAX_SEC / 2;
      }
      const mute = (id, x, y) => remainders.push({ ...merged, id, effect: 'mute', in: x, out: y, toneRemainder: true, words: 0, sound: undefined });
      if (merged.in > wIn) mute(`${merged.id}#m0`, wIn, merged.in);
      if (wOut > merged.out) mute(`${merged.id}#m1`, merged.out, wOut);
      sized[sized.length - 1] = merged;
    } else sized.push(t);
  }
  out.length = 0;
  out.push(...rest, ...remainders, ...sized);
}

/**
 * Scenes from a refined EDL (ops:docs/superpowers/specs/2026-11-06-content-filter-scenes-design.md).
 * A scene's effect (profile `scenes:` thresholds on trusted axes, or the
 * override's `sceneOverrides.<id>.effect`) takes over from the cues inside it:
 * skip -> one skip-card; blackout -> a black overlay piece per synced segment.
 * Word mutes, credits and anything that hides more stay. Only an approved card
 * (sceneOverrides.<id>.card.text) is ever shown; otherwise generic text.
 * Mutates `out`; returns a summary for the hook's log.
 */
const SCENE_BRIDGE_SEC = 30;

function applyScenes(out, { edl, profile, override, sync, refinedEdl }) {
  const scenes = refinedEdl ? edl?.scenes || [] : [];
  const trusted = trustedAxes(edl);
  const summary = { scenes: scenes.length, byEffect: {}, untrusted: SCENE_AXES.filter((a) => !trusted.has(a)) };
  if (!scenes.length) return summary;
  const ov = override?.sceneOverrides || {};
  const holdSec = profile?.treatments?.['skip-card']?.holdSec ?? 2.5;
  // A grown-up turned these scenes off: their cues play by their own rules even
  // where an overlapping scene's span covers them.
  const keepOwn = new Set(scenes.filter((sc) => {
    const so = ov[sc.id];
    return so?.disabled || so?.effect === 'off';
  }).flatMap((sc) => sc.cues || []));
  // Effects first, then bridge neighbours of a shared group with the same effect
  // across a short gap, so the child sees one black (or one card), not black-picture-black.
  // A household nudge on a scene (source clock, ms) replaces its in/out.
  const nudged = scenes.map((sc) => {
    const so = ov[sc.id];
    return Number.isFinite(so?.startMs) && Number.isFinite(so?.endMs)
      ? { ...sc, in: so.startMs / 1000, out: so.endMs / 1000, handFixed: true } : sc;
  });
  const ruled = [...nudged].sort((a, b) => a.in - b.in)
    .map((scene) => ({ scene, so: ov[scene.id] || {}, effect: sceneEffect(scene, { profile, sceneOverride: ov[scene.id] || {}, trusted }) }))
    .filter((r) => r.effect);
  const bridged = [];
  for (const r of ruled) {
    const prev = bridged[bridged.length - 1];
    const shares = prev && (prev.scene.groups || []).some((g) => (r.scene.groups || []).includes(g));
    if (prev && shares && prev.effect === r.effect && r.scene.in - prev.scene.out <= SCENE_BRIDGE_SEC) {
      prev.scene = { ...prev.scene, out: Math.max(prev.scene.out, r.scene.out), cues: [...(prev.scene.cues || []), ...(r.scene.cues || [])] };
      prev.so = prev.so.card ? prev.so : { ...prev.so, card: r.so.card };
      prev.bridged = (prev.bridged || 1) + 1;
      continue;
    }
    bridged.push({ ...r });
  }
  for (const { scene, so, effect } of bridged) {
    const spans = sync ? mapSpan(scene.in, scene.out, sync) : [{ in: scene.in, out: scene.out }];
    if (!spans.length) continue;
    const members = new Set(scene.cues || []);
    const inside = (c) => spans.some((sp) => c.in >= sp.in - 0.5 && c.out <= sp.out + 0.5);
    for (let i = out.length - 1; i >= 0; i--) {
      const c = out[i];
      const rank = HIDE_RANK[c.effect];
      if (rank == null || rank > HIDE_RANK[effect] || String(c.category || '').startsWith('credits')) continue;
      const base = String(c.id).split(/[#@]/)[0];
      const own = inside(c) && !keepOwn.has(base);
      if (!own && !members.has(base) && !(c.cues || []).some((id) => members.has(id))) continue;
      if (inside(c)) { out.splice(i, 1); continue; }
      // A member (or a subject piece with a member in the scene) that reaches outside the scene:
      // the scene takes over only its own time; the rest still hides.
      const rest = outsideSpans(c, spans);
      out.splice(i, 1, ...rest.map((r, k) => ({ ...c, id: rest.length > 1 ? `${c.id}#x${k}` : c.id, in: r.in, out: r.out, ...(c.firstPiece !== undefined ? { firstPiece: c.firstPiece && k === 0 } : {}) })));
    }
    const approved = so.card?.text || null;
    const category = `scene/${(scene.groups || [])[0] || 'other'}`;
    summary.byEffect[effect] = (summary.byEffect[effect] || 0) + 1;
    if (effect === 'skip') {
      out.push({ id: scene.id, scene: scene.id, effect: 'skip-card', category, in: spans[0].in, out: spans[spans.length - 1].out,
        holdSec, text: approved || 'Scene skipped.', precision: 'frame' });
    } else {
      spans.forEach((sp, i) => out.push({ id: `${scene.id}#${i}`, scene: scene.id, effect, category, in: sp.in, out: sp.out,
        text: approved || 'Scene hidden.', cardSec: holdSec, firstPiece: i === 0, precision: 'frame' }));
    }
  }
  return summary;
}

/** The parts of [c.in, c.out] outside every span. */
function outsideSpans(c, spans) {
  let rest = [{ in: c.in, out: c.out }];
  for (const sp of spans) {
    rest = rest.flatMap((r) => {
      if (sp.out <= r.in || sp.in >= r.out) return [r];
      return [...(sp.in > r.in ? [{ in: r.in, out: sp.in }] : []), ...(sp.out < r.out ? [{ in: sp.out, out: r.out }] : [])];
    });
  }
  return rest.filter((r) => r.out - r.in > 1e-6);
}

/** One line for the debug overlay: how this copy is synced, or why refined times are not used. */
function summarizeSync(sync, { refinedEdl, syncFitsPart }) {
  if (!sync) return refinedEdl ? 'no sync: refined times not used' : 'no sync';
  const parts = [`sync ${sync.method || 'manual'}`];
  if (sync.segments?.length > 1) parts.push(`${sync.segments.length} segments`);
  if (typeof sync.medAbsResidSec === 'number') parts.push(`±${Math.round(sync.medAbsResidSec * 1000)}ms`);
  if (refinedEdl && !syncFitsPart) parts.push('other part: approx');
  return parts.join(' ');
}

/**
 * A refined cue may carry several on-screen segments and a region track.
 * Segments become separate cues (so a skip does not swallow the cutaway
 * between them); a region track splits an overlay cue into one cue per
 * keyframe with its `rect`. Non-overlay effects ignore regions.
 */
function expandMeasured(eff, ov) {
  let parts = [eff];
  if (Array.isArray(ov?.segments) && ov.segments.length > 1) {
    parts = ov.segments.map((s, i) => ({ ...eff, id: `${eff.id}#${i}`, in: s.in, out: s.out }));
  }
  if (!REGIONAL.has(eff.effect) || !Array.isArray(ov?.regions) || !ov.regions.length || eff.rect) return parts;
  const keys = ov.regions;
  const out = [];
  for (const p of parts) {
    for (let k = 0; k < keys.length - 1; k++) {
      const a = Math.max(p.in, keys[k].in); const b = Math.min(p.out, keys[k + 1].in);
      if (b <= a) continue;
      const key = keys[k];
      if (!key.whole && !(key.cells && key.cells.length)) continue; // track gap: nothing to cover
      const rect = key.whole ? undefined : (key.box || cellsRect(key.grid, key.cells));
      const prevPiece = out[out.length - 1];
      // A whole-frame sliver just before a box (a cut snapped to frames) takes that box.
      if (rect && prevPiece && !prevPiece.rect && prevPiece.in >= p.in && prevPiece.out === a && prevPiece.out - prevPiece.in < SLIVER_SEC) {
        prevPiece.out = b; prevPiece.rect = rect;
        continue;
      }
      out.push({ ...p, id: `${p.id}@${k}`, in: a, out: b, ...(rect ? { rect } : {}) });
    }
  }
  return out.length ? out : parts;
}

/** Bounding rect (fractions of the picture) of grid cells, row-major from 0. */
export function cellsRect(grid, cells) {
  if (!grid || !cells?.length) return undefined;
  const rows = cells.map((c) => Math.floor(c / grid)); const cols = cells.map((c) => c % grid);
  const r0 = Math.min(...rows); const r1 = Math.max(...rows); const c0 = Math.min(...cols); const c1 = Math.max(...cols);
  return { x: c0 / grid, y: r0 / grid, w: (c1 - c0 + 1) / grid, h: (r1 - r0 + 1) / grid };
}

/**
 * All effective cues active at time `t` (start inclusive, end exclusive).
 * @returns {Array}
 */
export function cuesActiveAt(cues, t) {
  return (cues || []).filter((c) => t >= c.in && t < c.out);
}

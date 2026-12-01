/**
 * A part added by hand on the review page (ops:docs/superpowers/specs/2026-11-30-content-filter-hand-added-parts-design.md):
 * what it is, its category, label, handling and span, as a draft until it is saved (S). The server
 * stores it as an `override.addCues` entry (ContentFilterReview.addPart).
 */
import { effectChoices } from './RowEditor.jsx';
import { resolveEffectiveCues } from '../../../../../__app_modules/media/media/browser/content-filter/contentFilter.js';
import { reviewRows } from '../../../../../__app_modules/media/media/cli/contentfilter/reviewRows.mjs';

/** The smallest part (the server's MIN_PART_SEC). */
export const MIN_PART_SEC = 0.05;

/**
 * What it is: the channel (`kind`) and the defaults a new part takes (owner ruling 3, 2026-11-30:
 * Word -> mute, On screen -> blur, Sound -> mute, Whole scene -> skip). `length` seconds from `lead`
 * seconds before the playhead.
 */
export const PART_KINDS = Object.freeze({
  word: { label: 'Word', kind: 'speech', modality: 'said', effect: 'mute', length: 0.6, lead: 0.1 },
  screen: { label: 'On screen', kind: 'visual', modality: 'shown', effect: 'blur', length: 3, lead: 0 },
  sound: { label: 'Sound', kind: 'sound', modality: 'heard', effect: 'mute', length: 1, lead: 0 },
  scene: { label: 'Whole scene', kind: 'visual', modality: 'shown', effect: 'skip', length: 10, lead: 0 },
});
export const WHAT_ORDER = ['word', 'screen', 'sound', 'scene'];

const item = (value, label) => ({ value, label });
/** Words: the language groups as the sources spell them (the label says the word). */
export const WORD_CATEGORIES = [{ group: 'Language', items: [
  item('language/profanity', 'Profanity'), item('language/blasphemy', 'Blasphemy'), item('language/language_sexual', 'Sexual words'),
  item('language/language_racial', 'Slurs'), item('language/language_childish', 'Childish words'),
] }];
/** Everything else: the sources' category paths in use (VidAngel's leaves). */
export const OTHER_CATEGORIES = [
  { group: 'Violence', items: [item('violence_blood_gore/non_graphic', 'Violence'), item('violence_blood_gore/graphic', 'Graphic violence'), item('violence_blood_gore/gore', 'Gore'),
    item('violence_blood_gore/violence_images', 'Violent images'), item('violence_blood_gore/implied', 'Implied violence'), item('violence_blood_gore/objectionable', 'Objectionable'),
    item('violence_blood_gore/vulgar_gestures', 'Vulgar gestures')] },
  { group: 'Nudity and immodesty', items: [item('sex_nudity_immodesty/immodesty_female', 'Immodesty (female)'), item('sex_nudity_immodesty/immodesty_male', 'Immodesty (male)'),
    item('sex_nudity_immodesty/immodesty_both', 'Immodesty (both)'), item('sex_nudity_immodesty/nudity_female', 'Nudity (female)'), item('sex_nudity_immodesty/nudity_male', 'Nudity (male)'),
    item('sex_nudity_immodesty/nudity_both', 'Nudity (both)'), item('sex_nudity_immodesty/implied_nudity', 'Implied nudity'),
    item('sex_nudity_immodesty/nudity_statues_and_paintings', 'Statues and paintings')] },
  { group: 'Sex', items: [item('sex_any/sexually_suggestive', 'Sexually suggestive'), item('sex_any/implied_not_shown', 'Implied, not shown'),
    item('sex_any/shown_w_o_nudity', 'Shown without nudity'), item('sex_any/shown_w_nudity', 'Shown with nudity'), item('sex_any/sexual_assault', 'Sexual assault')] },
  { group: 'Alcohol and drugs', items: [item('alcohol_or_drug_use/drugs_legal', 'Alcohol, tobacco'), item('alcohol_or_drug_use/drugs_illegal', 'Illegal drugs'),
    item('alcohol_or_drug_use/drugs_implied', 'Implied drug use')] },
  { group: 'Kissing', items: [item('kissing/kissing_normal', 'Kissing'), item('kissing/kissing_passion', 'Passionate kissing')] },
  { group: 'Other', items: [item('frightening_intense', 'Frightening, intense'), item('human_functions/bodily_functions', 'Bodily functions'),
    item('human_functions/medical_graphic', 'Graphic medical'), item('human_functions/medical_procedures', 'Medical procedures'),
    item('human_functions/life_events', 'Life events'), item('credits/opening_credits', 'Opening credits'), item('credits/closing_credits', 'Closing credits'), item('other', 'Other')] },
];

/** The categories offered for what it is: language for a word, the rest otherwise (Mantine grouped data). */
export const categoriesFor = (what) => (what === 'word' ? WORD_CATEGORIES : OTHER_CATEGORIES);
const known = (what, category) => categoriesFor(what).some((g) => g.items.some((i) => i.value === category));

/** The handling choices for what it is (the channel's effects; no "settings" or "off" for a new part). */
export const handlingFor = (what) => effectChoices(PART_KINDS[what].modality).filter((o) => o.value !== 'profile' && o.value !== 'off');

const r3 = (t) => Math.round(t * 1000) / 1000;
const spanFor = (start, what) => {
  const k = PART_KINDS[what];
  const a = r3(Math.max(0, start - k.lead));
  return [a, r3(a + k.length)];
};

/** A new draft at the playhead `t` (seconds). */
export function draftAt(t, what = 'word') {
  const k = PART_KINDS[what];
  return { what, kind: k.kind, effect: k.effect, span: spanFor(Number(t) || 0, what), category: '', label: '', touched: false, effectChosen: false };
}

/**
 * Change what it is: the channel, the default handling (unless one was chosen and still fits), the
 * category (kept if it is offered for the new one) and, while the span is untouched, its length.
 */
export function withWhat(draft, what) {
  const k = PART_KINDS[what];
  const fits = handlingFor(what).some((o) => o.value === draft.effect);
  const start = draft.touched ? null : draft.span[0] + PART_KINDS[draft.what].lead;
  return {
    ...draft, what, kind: k.kind,
    effect: draft.effectChosen && fits && what !== 'scene' ? draft.effect : k.effect,
    effectChosen: draft.effectChosen && fits && what !== 'scene',
    category: known(what, draft.category) ? draft.category : '',
    span: draft.touched ? draft.span : spanFor(start, what),
  };
}

/** Why the draft cannot be saved, in the card's words, or null. */
export function checkDraft(d) {
  if (!d.category) return 'Choose a category for this part.';
  if (!String(d.label || '').trim()) return 'Say what this part is (a word or a few words).';
  if (!(d.span[1] - d.span[0] >= MIN_PART_SEC - 1e-9)) return `A part must be at least ${MIN_PART_SEC} seconds long.`;
  return null;
}

/** The body `POST /:rk/parts` takes. */
export const toPart = (d) => ({ kind: d.kind, category: d.category, label: String(d.label || '').trim(), in: r3(d.span[0]), out: r3(d.span[1]), effect: d.effect });

/** The cue the preview plays for a draft (resolver `drafts.$add`). */
export const previewCue = (d) => ({ id: 'hand-draft', source: 'household', precision: 'ms', ...toPart(d), label: String(d.label || '').trim() || 'New part' });

/**
 * The review as the page shows it while its own hand-part writes wait for the re-audit: a saved part's
 * row (`held`, from the save's answer) is listed until the audit lists it, and a removed one (`gone`,
 * row ids) is hidden until the audit drops it. No edits: the same object.
 */
export function withHandEdits(data, held = [], gone = []) {
  if (!data?.rows || (!held.length && !gone.length)) return data;
  const rows = data.rows.filter((r) => !gone.includes(r.id));
  for (const h of held) if (!gone.includes(h.id) && !rows.some((r) => r.id === h.id)) rows.push(h);
  return { ...data, rows };
}

/**
 * The row the next audit will list for a part just saved, built as the audit builds it (the player's
 * resolver and reviewRows), approved by who added it. The page holds it until the re-audit lands.
 */
export function provisionalRow(part) {
  if (!part?.id) return null;
  const override = { addCues: [part] };
  const cues = resolveEffectiveCues({ edl: { cues: [] }, profile: {}, override });
  const row = reviewRows({ cues, source: [part], refined: { cues: [] }, override }).find((r) => r.id === `cue:${part.id}`);
  if (!row) return null;
  const by = part.by ?? null;
  return { ...row, reviewed: { by, at: null }, verdict: { verdict: 'approve', by }, bleepLevel: null };
}

/** What a saved hand row is (its Details), from its channel and handling. */
export function whatOfRow(row) {
  if (row.modality === 'said') return 'word';
  if (row.modality === 'heard') return 'sound';
  return row.effect === 'skip' || row.effect === 'skip-card' ? 'scene' : 'screen';
}

/** A new part marked with I and O (either order): a draft from `a` to `b`, the span as marked. */
export function draftSpan(a, b, what = 'word') {
  const lo = r3(Math.min(a, b));
  const hi = r3(Math.max(a, b));
  return { ...draftAt(lo, what), span: [lo, hi], touched: true };
}

/** A row's or a draft's channel: 'audio' (said, heard; speech, sound) or 'picture' (shown; visual), else null. */
export function channelOf(x) {
  const m = x?.modality;
  if (m === 'said' || m === 'heard') return 'audio';
  if (m === 'shown') return 'picture';
  if (x?.kind === 'speech' || x?.kind === 'sound') return 'audio';
  if (x?.kind === 'visual') return 'picture';
  return null;
}

/**
 * The rows whose `[in, out]` crosses `span` (touching end to end is not crossing). With `channel`, only
 * the rows on that channel: a word inside a blur is normal, not an overlap (coordinator ruling 2026-12-01).
 */
export const overlapsOf = (span, rows = [], channel = null) => rows.filter((r) => Number.isFinite(r.in) && Number.isFinite(r.out) && r.in < span[1] && span[0] < r.out
  && (!channel || channelOf(r) === channel));

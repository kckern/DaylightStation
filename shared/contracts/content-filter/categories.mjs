/**
 * The content-filter category lists, shared by the hand-part card and the subtitle situation pass.
 * (Moved from the Admin handPart module; values and labels are unchanged.)
 */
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

const labelOf = (path) => {
  for (const g of OTHER_CATEGORIES) for (const i of g.items) if (i.value === path) return i.label;
  throw new Error(`unknown category ${path}`);
};
const leaves = (...paths) => Object.fromEntries(paths.map((p) => [p, labelOf(p)]));

/** The situation groups a subtitle pass can ask about: a yes/no statement per group and its leaves. */
export const SITUATION_GROUPS = Object.freeze([
  { key: 'violence', path: 'violence_blood_gore', label: 'Violence', present: 'The scene shows or describes violence, blood or gore.',
    leaves: leaves('violence_blood_gore/non_graphic', 'violence_blood_gore/graphic', 'violence_blood_gore/implied') },
  { key: 'frightening', path: 'frightening_intense', label: labelOf('frightening_intense'), present: 'The scene is frightening or intense.', leaves: null },
  { key: 'sex', path: 'sex_any', label: 'Sex', present: 'The scene involves sexual content, suggestion or assault.',
    leaves: leaves('sex_any/sexually_suggestive', 'sex_any/implied_not_shown', 'sex_any/sexual_assault') },
  { key: 'drugs', path: 'alcohol_or_drug_use', label: 'Alcohol and drugs', present: 'The scene involves alcohol, tobacco or drug use.',
    leaves: leaves('alcohol_or_drug_use/drugs_legal', 'alcohol_or_drug_use/drugs_illegal', 'alcohol_or_drug_use/drugs_implied') },
]);

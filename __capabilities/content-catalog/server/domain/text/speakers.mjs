// __capabilities/content-catalog/server/domain/text/speakers.mjs
// A conference speaker as a person (spec 10.2 speaker row): the byline without its
// office title, and one slug per person whatever the title in front. Pure.
import { talkByline } from './textBlocks.mjs';

/** Office titles that stand before a speaker's name in a talk's byline. */
const HONORIFICS = /^(?:elder|president|sister|brother|bishop)\s+/i;

/**
 * "Elder Gary E. Stevenson" (or the raw "By Elder … • Of the …") → "Gary E. Stevenson".
 * @param {string} speaker
 * @returns {string}
 */
export function speakerName(speaker) {
  return talkByline(speaker).byline.replace(HONORIFICS, '').trim();
}

/**
 * "gary-e-stevenson": the name folded to ASCII letters and digits, hyphen-joined; ''
 * for no name. Used in the speaker list id `text:talk/speaker/<slug>`.
 * @param {string} speaker
 * @returns {string}
 */
export function speakerSlug(speaker) {
  return speakerName(speaker)
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/['‘’ʼ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

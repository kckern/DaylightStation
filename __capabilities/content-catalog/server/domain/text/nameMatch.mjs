// __capabilities/content-catalog/server/domain/text/nameMatch.mjs
// How a name (a song title or first line, a talk title, a speaker, a poem's title or
// author) matches a search (spec 10.4): whole words, the last word of the query perhaps
// typed in part (two letters or more), never letters inside a word. Pure.
import { foldWords } from './TextIndex.mjs';

export { foldWords };

/**
 * @param {string[]} words - the name, folded (foldWords)
 * @param {string[]} tokens - the query, folded
 * @returns {boolean}
 */
export function nameMatches(words, tokens) {
  if (!words?.length || !tokens?.length) return false;
  const last = tokens.length - 1;
  return tokens.every((token, i) => words.includes(token)
    || (i === last && token.length >= 2 && words.some(w => w.startsWith(token))));
}

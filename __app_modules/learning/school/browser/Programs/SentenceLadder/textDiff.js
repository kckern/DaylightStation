/**
 * Character-level diff for the Review surface (design §5).
 *
 * The 2016 app pulled in google-diff-match-patch for this. Sentences here are
 * a few dozen characters, so a plain LCS table is exact, instant, and one
 * fewer dependency — the library's speedups all target documents.
 *
 * Operates on code POINTS so a Hangul syllable (or an emoji) is one unit and
 * never splits into halves that render as replacement characters.
 */

/**
 * @param {string} expected
 * @param {string} given
 * @returns {Array<{type: 'same'|'added'|'removed', text: string}>}
 */
export function diffChars(expected, given) {
  const a = [...String(expected ?? '')];
  const b = [...String(given ?? '')];
  const parts = [];
  walkDiff(a, b, (type, i, j) => {
    const text = type === 'added' ? b[j] : a[i];
    const last = parts[parts.length - 1];
    if (last && last.type === type) last.text += text;
    else parts.push({ type, text });
  });
  return parts;
}

function walkDiff(a, b, visit) {
  // LCS length table.
  const table = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i][j] = a[i] === b[j]
        ? table[i + 1][j + 1] + 1
        : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }

  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { visit('same', i, j); i += 1; j += 1; }
    else if (table[i + 1][j] >= table[i][j + 1]) { visit('removed', i, j); i += 1; }
    else { visit('added', i, j); j += 1; }
  }
  while (i < a.length) { visit('removed', i, j); i += 1; }
  while (j < b.length) { visit('added', i, j); j += 1; }
}

/**
 * Align whole words for interpretation feedback. Keep the original wording,
 * case, whitespace and punctuation on each line.
 *
 * @returns {{given: Array<{text: string, match: boolean}>, answer: Array<{text: string, match: boolean}>}}
 */
export function matchParts(answer, given) {
  const words = (value) => [...String(value ?? '').matchAll(/[\p{L}\p{N}\p{M}]+(?:['’][\p{L}\p{N}\p{M}]+)*/gu)];
  const a = words(answer);
  const b = words(given);
  const wordKey = ([word]) => word.normalize().toLowerCase().replaceAll('’', "'");
  const sharedAnswer = new Set();
  const sharedGiven = new Set();
  walkDiff(a.map(wordKey), b.map(wordKey), (type, i, j) => {
    if (type === 'same') {
      sharedAnswer.add(i);
      sharedGiven.add(j);
    }
  });
  const out = { given: [], answer: [] };
  const push = (list, text, match) => {
    if (!text) return;
    const last = list[list.length - 1];
    if (last && last.match === match) last.text += text;
    else list.push({ text, match });
  };
  const addLine = (list, value, tokens, shared) => {
    const text = String(value ?? '');
    let end = 0;
    tokens.forEach(({ 0: word, index }, i) => {
      const separator = text.slice(end, index);
      push(list, separator, /^\s+$/.test(separator) && shared.has(i - 1) && shared.has(i));
      push(list, word, shared.has(i));
      end = index + word.length;
    });
    push(list, text.slice(end), false);
  };
  addLine(out.answer, answer, a, sharedAnswer);
  addLine(out.given, given, b, sharedGiven);
  return out;
}

export default diffChars;

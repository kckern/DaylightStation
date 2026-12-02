/**
 * Scripture text layout marks, one copy for the web (scripture-guide.jsx) and home's
 * text route. §¶ and ¶ start a paragraph, ▼ starts poetry, ◄ returns to prose, / breaks
 * a poetry line, _ indents the next line. ｢n｣ is a footnote mark (removed); ｟word｠ is
 * small caps (raised to capitals). Subscripts ("Alma₂") are text and stay.
 */
export const SCRIPTURE_MARKS = /(§¶|¶|▼|◄|\/|_)/;

/** One line's text as shown: footnote marks gone, small caps raised. Same rules as the web's processLine. */
export function cleanScriptureLine(line) {
  return String(line ?? '').trim().replace(/｢\d+｣/g, '').replace(/｟(.*?)｠/g, (_, m) => ` ${m.toUpperCase()}`);
}

/**
 * One verse's lines: [{text, indent, break}], where break says what precedes the line:
 * 'para' (a paragraph, poetry or prose start), 'line' (a poetry line break) or null.
 */
export function verseLines(text) {
  const out = [];
  let current = '';
  let indent = false;
  let pending = null;
  const push = () => {
    const t = cleanScriptureLine(current).replace(/\s{2,}/g, ' ').trim();
    if (t) {
      out.push({ text: t, indent, break: pending });
      pending = null;
    }
    current = '';
    indent = false;
  };
  for (const token of String(text ?? '').split(SCRIPTURE_MARKS)) {
    switch (token) {
      case '§¶': case '¶': case '▼': case '◄': push(); pending = 'para'; break;
      case '/': push(); pending = pending ?? 'line'; break;
      case '_': indent = true; break;
      default: current += token;
    }
  }
  push();
  return out;
}

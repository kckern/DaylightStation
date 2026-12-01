/**
 * Text blocks for every text kind (spec 4.2): scripture verses, talk paragraphs, poem and
 * hymn stanzas become one block shape, so the phone never parses scripture marks or "##".
 * Pure: no I/O.
 */
import { cleanScriptureLine, verseLines } from '#shared/contracts/media/scriptureMarks.mjs';

const NBSP = / /g;

/** Letters and digits in a string: the weight both home and the phone estimate by (spec 4.2). */
export function countChars(s) {
  return (String(s ?? '').match(/[\p{L}\p{N}]/gu) || []).length;
}
const sum = (lines) => lines.reduce((n, l) => n + countChars(l.text), 0);

const NOTE_ORDER = [['section_title', 'section'], ['background', 'background'], ['summary', 'summary']];

/** Scripture verses (the chapter file's array) as blocks: notes and heading before their verse. */
export function scriptureBlocks(verses) {
  const blocks = [];
  for (const v of Array.isArray(verses) ? verses : []) {
    const h = v?.headings || {};
    for (const [key, role] of NOTE_ORDER) if (h[key]) blocks.push({ t: 'note', role, text: cleanScriptureLine(h[key]) });
    if (h.heading) blocks.push({ t: 'heading', text: cleanScriptureLine(h.heading) });
    // A subtitle is shown only when there is no section_title: that keeps the D&C date and place
    // ("August 1831 • Missouri River") and drops the Book of Mormon's book-range caption ("1 Nephi–Omni"),
    // which belongs to its title. title, subheading and section_subtitle are never shown.
    if (h.subtitle && !h.section_title) blocks.push({ t: 'note', role: 'subtitle', text: cleanScriptureLine(h.subtitle) });
    if (h.headnote) blocks.push({ t: 'note', role: 'headnote', text: cleanScriptureLine(h.headnote) });
    const lines = verseLines(v?.text);
    if (lines.length) blocks.push({ t: 'verse', n: String(v?.verse ?? ''), lines, chars: sum(lines) });
  }
  return blocks;
}

/** A talk's `content` (paragraph strings; "## " strings are section headings). */
export function talkBlocks(content) {
  const blocks = [];
  for (const raw of Array.isArray(content) ? content : []) {
    const s = String(raw ?? '').replace(NBSP, ' ').trim();
    if (!s) continue;
    if (s.startsWith('## ')) { blocks.push({ t: 'heading', text: s.slice(3).trim() }); continue; }
    const lines = [{ text: s }];
    blocks.push({ t: 'para', lines, chars: sum(lines) });
  }
  return blocks;
}

/** Poem or hymn stanzas (arrays of lines), numbered from 1. */
export function stanzaBlocks(stanzas) {
  const blocks = [];
  let n = 0;
  for (const stanza of Array.isArray(stanzas) ? stanzas : []) {
    const lines = (Array.isArray(stanza) ? stanza : [stanza])
      .map(l => String(l ?? '').trim()).filter(Boolean).map(text => ({ text }));
    if (lines.length) blocks.push({ t: 'stanza', n: ++n, lines, chars: sum(lines) });
  }
  return blocks;
}

/** A talk file's speaker line as a byline: "By " and "Presented by " removed, " • …" split off as the office. */
export function talkByline(speaker) {
  let s = String(speaker ?? '').replace(NBSP, ' ').replace(/\s+/g, ' ').trim();
  let office = null;
  const dot = s.indexOf(' • ');
  if (dot >= 0) { office = s.slice(dot + 3).trim() || null; s = s.slice(0, dot).trim(); }
  s = s.replace(/^By\s+/i, '').replace(/^Presented by\s+/i, '');
  return { byline: s, office };
}

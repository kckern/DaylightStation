import { describe, it, expect } from 'vitest';
import { SCRIPTURE_MARKS, cleanScriptureLine, verseLines } from './scriptureMarks.mjs';

describe('scriptureMarks', () => {
  it('splits on the six marks and keeps them', () => {
    expect('a¶b/c'.split(SCRIPTURE_MARKS)).toEqual(['a', '¶', 'b', '/', 'c']);
  });
  it('removes footnote marks, keeps subscripts, raises small caps', () => {
    expect(cleanScriptureLine(' Alma₂ said｢3050｣ ｟lord｠ ')).toBe('Alma₂ said  LORD');
  });
  it('turns a prose verse into one line', () => {
    expect(verseLines('§¶◄And it came to pass｢3050｣ that they went. ')).toEqual([
      { text: 'And it came to pass that they went.', indent: false, break: 'para' },
    ]);
  });
  it('marks a paragraph start inside a verse', () => {
    expect(verseLines('after labor ¶Now, as Alma')).toEqual([
      { text: 'after labor', indent: false, break: null },
      { text: 'Now, as Alma', indent: false, break: 'para' },
    ]);
  });
  it('turns poetry marks into line breaks and indents', () => {
    expect(verseLines('▼The Lord is my shepherd;/_I shall not want.')).toEqual([
      { text: 'The Lord is my shepherd;', indent: false, break: 'para' },
      { text: 'I shall not want.', indent: true, break: 'line' },
    ]);
  });
  it('answers no lines for empty text', () => {
    expect(verseLines('')).toEqual([]);
    expect(verseLines(null)).toEqual([]);
  });
});

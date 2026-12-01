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
  it('drops an indent that a paragraph mark follows (as the web does)', () => {
    expect(verseLines('_¶text')).toEqual([{ text: 'text', indent: false, break: 'para' }]);
  });
  it('treats a / at the start of a verse as a line break', () => {
    expect(verseLines('/first line/second')).toEqual([
      { text: 'first line', indent: false, break: 'line' },
      { text: 'second', indent: false, break: 'line' },
    ]);
  });
  it('starts a paragraph at a ◄ in the middle of poetry', () => {
    expect(verseLines('▼one/two◄prose after')).toEqual([
      { text: 'one', indent: false, break: 'para' },
      { text: 'two', indent: false, break: 'line' },
      { text: 'prose after', indent: false, break: 'para' },
    ]);
  });
});

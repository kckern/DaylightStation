import { describe, it, expect } from 'vitest';
import { convertVersesToScriptureData, scriptureDataToJSX } from './scripture-guide.jsx';

const verses = [
  { verse_id: '1', verse: '1', format: 'prose', headings: { heading: 'Some Success｢9｣' }, text: '§¶◄And it came to pass｢3050｣ that they did go forth. ' },
  { verse_id: '2', verse: '2', format: 'prose', text: 'And after much labor ¶Now, as Alma was teaching' },
  { verse_id: '3', verse: '3', format: 'poetry', text: '▼The Lord is my shepherd;/_I shall not want.' },
  { verse_id: '4', verse: '4', format: 'prose', text: '◄Alma₂ said ｟lord｠ unto them' },
];

describe('convertVersesToScriptureData (web output pinned)', () => {
  it('keeps its block grouping, footnote stripping and marks', () => {
    expect(convertVersesToScriptureData(verses)).toMatchSnapshot();
  });
});

describe('scriptureDataToJSX headings', () => {
  it('trims a heading, removes footnote marks and raises small caps (shared rule, intentional)', () => {
    const tree = scriptureDataToJSX([{ e: 'h4', heading: '  The ｟lord｠ speaks｢9｣ ' }]);
    const [h4] = tree.props.children;
    expect(h4.type).toBe('h4');
    expect(h4.props.children).toBe('The  LORD speaks');
  });
});

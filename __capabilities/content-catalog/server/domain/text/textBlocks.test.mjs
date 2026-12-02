import { describe, it, expect } from 'vitest';
import { countChars, scriptureBlocks, talkBlocks, stanzaBlocks, talkByline } from './textBlocks.mjs';

describe('textBlocks', () => {
  it('counts letters and digits only', () => {
    expect(countChars('Alma₂, 32: “faith”!')).toBe(12);   // ₂ is a digit (\p{N})
  });
  it('scripture: notes and heading before the verse, never timed', () => {
    const blocks = scriptureBlocks([
      { verse: '1', format: 'prose', headings: { section_title: 'Alma’s Discourse', heading: 'Some Success', summary: 'A sum｢1｣' }, text: '§¶◄And it came｢3050｣ to pass.' },
      { verse: '2', format: 'prose', text: 'And they began.' },
    ]);
    expect(blocks.map(b => b.t)).toEqual(['note', 'note', 'heading', 'verse', 'verse']);
    expect(blocks[0]).toEqual({ t: 'note', role: 'section', text: 'Alma’s Discourse' });
    expect(blocks[1]).toEqual({ t: 'note', role: 'summary', text: 'A sum' });
    expect(blocks[3]).toEqual({ t: 'verse', n: '1', lines: [{ text: 'And it came to pass.', indent: false, break: 'para' }], chars: 15 });
  });
  it('scripture: D&C subtitle is a note right after the heading, before the headnote', () => {
    const blocks = scriptureBlocks([
      { verse: '1', headings: { background: 'An epistle.', heading: 'The Waters', subtitle: 'August 1831 • Missouri River', headnote: 'A headnote.', title: 'Dropped', subheading: 'Dropped', section_subtitle: 'Dropped' }, text: 'Behold.' },
    ]);
    expect(blocks.filter(b => b.t !== 'verse')).toEqual([
      { t: 'note', role: 'background', text: 'An epistle.' },
      { t: 'heading', text: 'The Waters' },
      { t: 'note', role: 'subtitle', text: 'August 1831 • Missouri River' },
      { t: 'note', role: 'headnote', text: 'A headnote.' },
    ]);
  });
  it('scripture: a subtitle beside a section_title (Book of Mormon book-range caption) is not shown', () => {
    const blocks = scriptureBlocks([
      { verse: '1', headings: { title: 'The Small Plates', subtitle: '1 Nephi–Omni', section_title: 'The First Book of Nephi', heading: 'Lehi’s Vision' }, text: 'I, Nephi.' },
    ]);
    expect(blocks.filter(b => b.t !== 'verse')).toEqual([
      { t: 'note', role: 'section', text: 'The First Book of Nephi' },
      { t: 'heading', text: 'Lehi’s Vision' },
    ]);
  });
  it('every builder answers [] for null and non-array input', () => {
    for (const build of [scriptureBlocks, talkBlocks, stanzaBlocks]) {
      for (const input of [null, undefined, 'text', 42, { a: 1 }]) expect(build(input)).toEqual([]);
    }
  });
  it('talk: ## strings are headings, the rest paragraphs', () => {
    expect(talkBlocks(['Brothers and sisters.', '## Peace', 'Second.'])).toEqual([
      { t: 'para', lines: [{ text: 'Brothers and sisters.' }], chars: 18 },
      { t: 'heading', text: 'Peace' },
      { t: 'para', lines: [{ text: 'Second.' }], chars: 6 },
    ]);
  });
  it('poem and hymn: one stanza per array, numbered from 1', () => {
    expect(stanzaBlocks([['High on the mountain top', 'A banner is unfurled.'], ['For God remembers still']])).toEqual([
      { t: 'stanza', n: 1, lines: [{ text: 'High on the mountain top' }, { text: 'A banner is unfurled.' }], chars: 37 },
      { t: 'stanza', n: 2, lines: [{ text: 'For God remembers still' }], chars: 20 },
    ]);
  });
  it('empty stanzas are skipped and numbering stays contiguous', () => {
    expect(stanzaBlocks([['One'], [], ['', '  '], null, ['Two']]).map(b => [b.n, b.lines[0].text])).toEqual([[1, 'One'], [2, 'Two']]);
  });
  it('talk byline: By and Presented by removed, office split off', () => {
    expect(talkByline('By Elder Gary E. Stevenson • Of the Quorum of the Twelve Apostles'))
      .toEqual({ byline: 'Elder Gary E. Stevenson', office: 'Of the Quorum of the Twelve Apostles' });
    expect(talkByline('By Presented by Elder Henry B. Eyring')).toEqual({ byline: 'Elder Henry B. Eyring', office: null });
    expect(talkByline('By Sister Tamara\u00a0W. Runia • First Counselor'))   // the talk files carry no-break spaces
      .toEqual({ byline: 'Sister Tamara W. Runia', office: 'First Counselor' });
    expect(talkByline('Sister Tracy Y. Browning')).toEqual({ byline: 'Sister Tracy Y. Browning', office: null });
  });
});

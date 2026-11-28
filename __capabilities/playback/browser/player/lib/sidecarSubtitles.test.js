import { describe, expect, it } from 'vitest';
import { parseWebVtt, cuesAt, cueSpans } from './sidecarSubtitles.js';

const VTT = 'WEBVTT\n\n1\n00:03:35.950 --> 00:03:37.349\nIs Godzilla your favorite?\n\n'
  + 'NOTE a comment\n\n'
  + '2\n00:03:37.700 --> 00:03:39.299\n<i>He\'s a superman!</i>\n\n'
  + '03:38.000 --> 03:40.000 line:90%\nOverlap\ntwo lines\n';

describe('parseWebVtt / cuesAt', () => {
  const cues = parseWebVtt(VTT);
  it('reads cues with hour-less timestamps and settings, skipping NOTE', () => {
    expect(cues.map((c) => [c.start, c.end])).toEqual([[215.95, 217.349], [217.7, 219.299], [218, 220]]);
    expect(cues[2].text).toBe('Overlap\ntwo lines');
    expect(parseWebVtt('1\n00:00:01,000 --> 00:00:02,000\nnot vtt')).toEqual([]);
  });
  it('finds what shows at a time, including overlaps', () => {
    expect(cuesAt(cues, 1024)).toEqual([]);
    expect(cuesAt(cues, 216).map((c) => c.text)).toEqual(['Is Godzilla your favorite?']);
    expect(cuesAt(cues, 217.5)).toEqual([]);
    expect(cuesAt(cues, 218.5).map((c) => c.start)).toEqual([217.7, 218]);
    expect(cuesAt(cues, 220)).toEqual([]);
    expect(cuesAt([], 1)).toEqual([]);
  });
});

describe('cueSpans', () => {
  it('keeps italics/bold as flags, drops other markup, decodes entities', () => {
    expect(cueSpans('<i>He\'s</i> a <c.x>super</c>man &amp; more\n<b>two</b>')).toEqual([
      [{ text: "He's", i: true, b: false, u: false }, { text: ' a ', i: false, b: false, u: false },
        { text: 'super', i: false, b: false, u: false }, { text: 'man & more', i: false, b: false, u: false }],
      [{ text: 'two', i: false, b: true, u: false }],
    ]);
  });
});

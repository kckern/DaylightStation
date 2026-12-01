import { describe, it, expect } from 'vitest';
import { pickSubtitleStreams, audioLanguageOf, subtitleLines, clockCheck, isEnglish } from './subtitleSource.mjs';

describe('subtitleSource', () => {
  it('prefers the film language, then full over SDH, never forced, and says picture-only', () => {
    const part = { Stream: [
      { id: 1, streamType: 3, codec: 'pgs', languageCode: 'eng' },
      { id: 2, streamType: 3, codec: 'srt', languageCode: 'eng', hearingImpaired: true },
      { id: 3, streamType: 3, codec: 'srt', languageCode: 'eng', forced: true },
      { id: 4, streamType: 3, codec: 'ass', languageCode: 'fra' },
      { id: 5, streamType: 3, codec: 'srt', languageCode: 'eng' },
    ] };
    expect(pickSubtitleStreams(part, { audioLanguage: 'eng' }).streams.map((s) => s.id)).toEqual([5, 2, 4]);
    expect(pickSubtitleStreams(part, { audioLanguage: 'fra' }).streams.map((s) => s.id)).toEqual([4, 5, 2]);
    expect(pickSubtitleStreams({ Stream: [part.Stream[0]] }, {}).reason).toBe('picture-only');
    expect(pickSubtitleStreams({ Stream: [] }, {}).reason).toBe('none');
  });
  it('puts external first among equals and shapes the entries', () => {
    const part = { Stream: [
      { id: 1, streamType: 3, codec: 'srt', languageCode: 'eng' },
      { id: 2, streamType: 3, codec: 'srt', languageCode: 'eng', key: '/library/streams/2' },
    ] };
    const { streams, reason } = pickSubtitleStreams(part, { audioLanguage: 'eng' });
    expect(reason).toBeNull();
    expect(streams.map((s) => s.id)).toEqual([2, 1]);
    expect(streams[0]).toMatchObject({ id: 2, language: 'eng', codec: 'srt', forced: false, hearingImpaired: false, external: true });
  });
  it('reads Plex flags as flags: JSON booleans, and "1"/"0" as an XML-shaped payload carries them', () => {
    const part = { Stream: [
      { id: 1, streamType: 3, codec: 'srt', languageCode: 'eng', forced: '1' },
      { id: 2, streamType: 3, codec: 'srt', languageCode: 'eng', forced: '0', hearingImpaired: '1' },
      { id: 3, streamType: 3, codec: 'srt', languageCode: 'eng', forced: false, hearingImpaired: '0' },
    ] };
    const { streams } = pickSubtitleStreams(part, { audioLanguage: 'eng' });
    expect(streams.map((s) => [s.id, s.hearingImpaired])).toEqual([[3, false], [2, true]]);
    expect(audioLanguageOf({ Stream: [{ streamType: 2, languageCode: 'jpn', selected: '0' }, { streamType: 2, languageCode: 'eng', selected: '1' }] })).toBe('eng');
  });
  it('finds the audio language', () => {
    expect(audioLanguageOf({ Stream: [{ streamType: 2, languageCode: 'jpn' }, { streamType: 2, languageCode: 'eng', selected: true }] })).toBe('eng');
    expect(audioLanguageOf({ Stream: [{ streamType: 2, languageCode: 'jpn' }] })).toBe('jpn');
    expect(audioLanguageOf({ Stream: [] })).toBeNull();
  });
  it('reads overlapping, multi-line and out-of-order SRT blocks as sorted lines', () => {
    const srt = '2\n00:00:05,000 --> 00:00:07,000\nsecond block\n\n1\n00:00:01,000 --> 00:00:04,000\n- first speaker\n- the tower is near\n\n3\n00:00:03,500 --> 00:00:06,000\noverlapping block\n';
    const lines = subtitleLines(srt, 'srt');
    expect(lines.map((l) => l.start)).toEqual([1, 3.5, 5]);
    expect(lines[0].text).toBe('- first speaker - the tower is near');
  });
  it('keeps the subtitle case only when asked', () => {
    const srt = '1\n00:00:01,000 --> 00:00:02,000\nThe Tower is NEAR\n';
    expect(subtitleLines(srt, 'srt')[0].text).toBe('the tower is near');
    expect(subtitleLines(srt, 'srt', { keepCase: true })[0].text).toBe('The Tower is NEAR');
  });
  it('reads ASS dialogue lines', () => {
    const ass = '[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:02.00,0:00:03.50,Default,,0,0,0,,{\\i1}the bridge{\\i0}\\Nis out\n';
    expect(subtitleLines(ass, 'ass')).toEqual([{ start: 2, end: 3.5, text: 'the bridge is out' }]);
  });
  it('clockCheck refuses a stream timed for another copy', () => {
    const at = (end) => [{ start: 1, end: 2, text: 'a' }, { start: end - 1, end, text: 'b' }];
    expect(clockCheck(at(5900), 6000)).toMatchObject({ fits: true });
    expect(clockCheck(at(6261), 6000)).toMatchObject({ fits: false, reason: 'runs-past' });
    expect(clockCheck(at(2900), 6000)).toMatchObject({ fits: false, reason: 'ends-early' });
    expect(clockCheck(at(9999), null)).toMatchObject({ fits: true });
  });
});

describe('subtitleSource: English and empty streams', () => {
  it('reads en-US style tags and the English name as English', () => {
    for (const l of ['en', 'eng', 'en-us', 'en_gb', 'english']) expect(isEnglish(l)).toBe(true);
    for (const l of ['fra', 'enm', 'eno', '', null]) expect(isEnglish(l)).toBe(false);
    const part = { Stream: [
      { id: 1, streamType: 3, codec: 'srt', languageCode: 'fra' },
      { id: 2, streamType: 3, codec: 'srt', language: 'English' },
    ] };
    expect(pickSubtitleStreams(part, {}).streams.map((s) => s.id)).toEqual([2, 1]);
  });
  it('clockCheck refuses a stream with no lines, whatever the runtime', () => {
    expect(clockCheck([], 6000)).toMatchObject({ fits: false, reason: 'no-lines' });
    expect(clockCheck([], null)).toMatchObject({ fits: false, reason: 'no-lines' });
  });
});

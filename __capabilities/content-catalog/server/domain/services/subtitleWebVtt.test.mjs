import { describe, expect, it } from 'vitest';
import { srtToVtt, assToVtt, toWebVtt, vttTimestamp, sniffSubtitleFormat, decodeSubtitleBytes } from './subtitleWebVtt.mjs';

// The head of the real external SRT on plex:655577 (stream 1444228), CRLF and BOM added.
const SRT = '\uFEFF1\r\n00:00:06,000 --> 00:00:12,074\r\nOpenSubtitles recommends using Nord VPN\r\nfrom 3.49 USD/month ----> osdb.link/vpn\r\n\r\n'
  + '2\r\n00:03:35,950 --> 00:03:37,349\r\nIs Godzilla your favorite?\r\n\r\n'
  + '3\r\n00:03:37,700 --> 00:03:39,299\r\n<font color="#ffff00"><i>He\'s a superman!</i></font>\r\n\r\n'
  + '4\r\n00:03:41,650 --> 00:03:43,549\r\n{\\an8}Come on, Ken,\r\ntime for lunch.\r\n';

describe('srtToVtt', () => {
  it('converts the timing, keeps the cue ids and line breaks, drops <font> and {\\an8}', () => {
    expect(srtToVtt(SRT)).toBe([
      'WEBVTT', '',
      '1', '00:00:06.000 --> 00:00:12.074', 'OpenSubtitles recommends using Nord VPN', 'from 3.49 USD/month -> osdb.link/vpn', '',
      '2', '00:03:35.950 --> 00:03:37.349', 'Is Godzilla your favorite?', '',
      '3', '00:03:37.700 --> 00:03:39.299', "<i>He's a superman!</i>", '',
      '4', '00:03:41.650 --> 00:03:43.549', 'Come on, Ken,', 'time for lunch.', '',
    ].join('\n'));
  });

  it('never lets "-->" through inside cue text', () => {
    const body = srtToVtt(SRT).split('\n').filter((l) => !/^\d\d:\d\d:\d\d\.\d{3} --> /.test(l));
    expect(body.some((l) => l.includes('-->'))).toBe(false);
  });

  it('accepts short hours and missing milliseconds, skips broken cues', () => {
    const vtt = srtToVtt('1\n0:00:01 --> 0:00:02,5\nhi\n\n2\nnot a timing\nx\n\n3\n00:00:05,000 --> 00:00:04,000\nbackwards\n');
    expect(vtt).toBe('WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.500\nhi\n');
  });
});

describe('assToVtt', () => {
  const ASS = [
    '[Script Info]', 'Title: x', '', '[V4+ Styles]', 'Format: Name, Fontname', 'Style: Default,Arial', '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    'Dialogue: 0,0:00:10.50,0:00:12.00,Default,,0,0,0,,{\\i1}Second{\\i0}, with a comma\\Nand a break',
    'Dialogue: 0,0:00:01.00,0:00:02.25,Default,,0,0,0,,First\\hline',
    'Comment: 0,0:00:03.00,0:00:04.00,Default,,0,0,0,,not shown',
  ].join('\n');

  it('takes Dialogue lines in time order, text only', () => {
    expect(assToVtt(ASS)).toBe([
      'WEBVTT', '',
      '00:00:01.000 --> 00:00:02.250', 'First line', '',
      '00:00:10.500 --> 00:00:12.000', 'Second, with a comma', 'and a break', '',
    ].join('\n'));
  });

  it('is sniffed from the text whatever codec Plex reported', () => {
    expect(sniffSubtitleFormat(ASS, 'srt')).toBe('ass');
    expect(toWebVtt(ASS, 'srt')).toMatchObject({ sourceFormat: 'ass', cueCount: 2 });
  });
});

describe('toWebVtt', () => {
  it('passes WebVTT through', () => {
    expect(toWebVtt('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nhi')).toEqual({
      vtt: 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nhi\n', sourceFormat: 'vtt', cueCount: 1,
    });
  });
  it('converts SubRip and counts cues', () => {
    expect(toWebVtt(SRT, 'srt')).toMatchObject({ sourceFormat: 'srt', cueCount: 4 });
  });
});

describe('helpers', () => {
  it('formats timestamps', () => {
    expect(vttTimestamp(0)).toBe('00:00:00.000');
    expect(vttTimestamp(3723.0456)).toBe('01:02:03.046');
  });
  it('decodes UTF-8, and Windows-1252 when the bytes are not UTF-8', () => {
    expect(decodeSubtitleBytes(Buffer.from('\uFEFF한국어', 'utf8'))).toBe('한국어');
    expect(decodeSubtitleBytes(Uint8Array.from([0x46, 0x72, 0x61, 0x6e, 0xe7, 0x61, 0x69, 0x73]))).toBe('Français');
  });
});

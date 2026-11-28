import { describe, expect, it } from 'vitest';
import { subtitleKind, subtitleDelivery, plexSubtitleSidecarUrl, parseSidecarParams } from './subtitles.mjs';

describe('subtitleKind / subtitleDelivery', () => {
  it('text subtitles are drawn by the Player', () => {
    for (const c of ['srt', 'subrip', 'ass', 'ssa', 'mov_text', 'webvtt', 'text', 'SRT']) {
      expect(subtitleKind(c)).toBe('text');
      expect(subtitleDelivery({ kind: subtitleKind(c) })).toBe('sidecar');
    }
  });
  it('image subtitles, and anything unknown, keep the burn', () => {
    for (const c of ['pgs', 'hdmv_pgs_subtitle', 'vobsub', 'dvd_subtitle', 'dvb_subtitle']) {
      expect(subtitleKind(c)).toBe('image');
      expect(subtitleDelivery({ kind: subtitleKind(c) })).toBe('burn');
    }
    expect(subtitleKind('eia_608')).toBeNull();
    expect(subtitleKind(undefined)).toBeNull();
    expect(subtitleDelivery({})).toBe('burn');
    expect(subtitleDelivery(null)).toBe('burn');
  });
});

describe('sidecar URL', () => {
  it('builds and parses the route for one stream of one item', () => {
    expect(plexSubtitleSidecarUrl('plex:655577', '1444228')).toBe('/api/v1/proxy/plex/subtitles/655577/1444228.vtt');
    expect(plexSubtitleSidecarUrl('655577', 1444228)).toBe('/api/v1/proxy/plex/subtitles/655577/1444228.vtt');
    expect(plexSubtitleSidecarUrl('655577', '../x')).toBeNull();
    expect(parseSidecarParams({ ratingKey: '655577', streamId: '1444228.vtt' })).toEqual({ ratingKey: '655577', streamId: '1444228' });
    expect(parseSidecarParams({ ratingKey: '655577', streamId: 'abc' })).toBeNull();
    expect(parseSidecarParams({ ratingKey: '6;', streamId: '1' })).toBeNull();
  });
});

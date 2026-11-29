import { describe, it, expect } from 'vitest';
import { toQueueItem } from "../../../__capabilities/playback/server/api/queue.mjs";

describe('toQueueItem', () => {
  it('passes through titlecard payload', () => {
    const item = {
      id: 'titlecard:test:0',
      source: 'titlecard',
      title: 'Hello',
      mediaType: 'image',
      mediaUrl: null,
      duration: 6,
      metadata: { contentFormat: 'titlecard' },
      slideshow: { duration: 6, effect: 'kenburns' },
      titlecard: {
        template: 'centered',
        text: { title: 'Hello', subtitle: 'World' },
        theme: 'warm-gold',
        css: { title: { fontSize: '4rem' } },
        imageUrl: '/api/v1/proxy/immich/assets/abc/original',
      },
    };

    const qi = toQueueItem(item);

    expect(qi.format).toBe('titlecard');
    expect(qi.titlecard).toEqual(item.titlecard);
    expect(qi.slideshow).toEqual(item.slideshow);
    expect(qi.mediaType).toBe('image');
  });

  it('omits titlecard field when not present', () => {
    const item = {
      id: 'immich:photo1',
      source: 'immich',
      title: 'Photo',
      mediaType: 'image',
      mediaUrl: '/api/v1/proxy/immich/assets/abc/original',
      duration: 0,
      metadata: {},
    };

    const qi = toQueueItem(item);

    expect(qi.titlecard).toBeUndefined();
  });

  it('preserves an item-level shader', () => {
    const qi = toQueueItem({
      id: 'immich:video',
      source: 'immich',
      mediaType: 'video',
      shader: 'focused',
      metadata: {},
    });

    expect(qi.shader).toBe('focused');
  });

  it('preserves capture-place wall clock and timezone for player overlays', () => {
    const qi = toQueueItem({
      id: 'immich:korea-photo',
      source: 'immich',
      title: '2018-10-08 16.30.33.jpg',
      mediaType: 'image',
      mediaUrl: '/photo.jpg',
      metadata: {
        capturedAt: '2018-10-08T07:30:33.095Z',
        localDateTime: '2018-10-08T16:30:33.095Z',
        captureTimeZone: 'Asia/Seoul',
      },
    });

    expect(qi.metadata).toMatchObject({
      capturedAt: '2018-10-08T07:30:33.095Z',
      localDateTime: '2018-10-08T16:30:33.095Z',
      captureTimeZone: 'Asia/Seoul',
    });
  });
});

describe('toQueueItem resume flag', () => {
  // The Player forwards an item's `resume: false` to /play, which then drops the
  // saved position: a default of false made every queued title (a program, a
  // watchlist) start from 0 even when it was 77% watched.
  it('omits resume when the source did not set it, so /play resumes', async () => {
    const { PlayableItem } = await import('../../../__capabilities/content-catalog/server/domain/capabilities/Playable.mjs');
    const item = new PlayableItem({ id: 'plex:1', source: 'plex', localId: '1', title: 'Episode', mediaType: 'video', mediaUrl: '/x', duration: 3762, resumable: true, resumePosition: 2914 });
    const qi = toQueueItem(item);
    expect(qi).not.toHaveProperty('resume');
    expect(qi.resumePosition).toBe(2914);
  });

  it('keeps an explicit resume: false (a surround part starts at its own top)', () => {
    expect(toQueueItem({ id: 'plex:2', title: 'Part', resume: false }).resume).toBe(false);
  });

  it('keeps an explicit resume: true', () => {
    expect(toQueueItem({ id: 'plex:3', title: 'Talk', resume: true }).resume).toBe(true);
  });
});
